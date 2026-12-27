import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readChangeDecisions } from '../core/change-decisions.js';
import {
  buildChangeSnapshot,
  CHANGE_LIFECYCLE_STATES,
  readChangeLifecycleMetadata,
  resolveDependency,
  type ChangeLifecycleMetadataStatus,
  type ChangeLifecycleState,
  type ChangeSnapshot,
  type ChangeSnapshotEntry,
} from '../core/change-metadata/lifecycle.js';
import { DEFAULT_CHANGE_TASK_MODEL } from '../core/change-metadata/schema.js';
import {
  resolveNextStep,
  type PendingDecision,
  type ResearchReverificationBlocker,
} from '../core/change-status-policy.js';
import { isNodeErrorCode } from '../core/file-state.js';
import { getChangeLastModified, ListCommand } from '../core/list.js';
import {
  projectOrgTaskGraph,
  selectRunnableOrgTasks,
  type OrgTaskGraph,
  type OrgTaskRunnableResult,
} from '../core/org-task-graph.js';
import { parseOrgTasksDocument } from '../core/parsers/org-tasks.js';
import { type OrgTaskPriority, getOrgTaskPriorityRank } from '../core/parsers/org-task-priority.js';
import { readProjectConfig } from '../core/project-config.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import { resolveResearchReverificationBlocker } from '../core/research/research-guidance.js';
import {
  isStoreSelectedRoot,
  resolveRootForCommand,
  toRootOutput,
} from '../core/root-selection.js';
import {
  formatInvalidChangePriorityMessage,
  readChangePriorityMarker,
} from '../utils/change-metadata.js';
import { resolveSchemaArtifactFormat } from '../utils/change-utils.js';
import { FileSystemUtils } from '../utils/file-system.js';
import {
  describeNestedChange,
  findNestedChanges,
  type NestedChangeFinding,
} from '../utils/nested-change.js';
import {
  getListedTaskProgress,
  resolveTaskFilesForChange,
  type InvalidTaskFileDiagnostic,
} from '../utils/task-progress.js';
import { getAvailableChanges } from './workflow/shared.js';

export interface ListCommandOptions {
  archived?: boolean;
  all?: boolean;
  state?: string;
  sort?: string;
  json?: boolean;
  store?: string;
  cwd?: string;
}

export interface ChangeListCounts {
  active: number;
  planning: number;
  aborted: number;
}

export interface ChangeListAttention {
  code:
    | 'invalid_tasks_file'
    | 'decision_pending'
    | 'reverification_needed'
    | 'dependency_cycle'
    | 'depends_on'
    | 'blocked_by_aborted'
    | 'aborted'
    | 'waiting'
    | 'ready_to_archive'
    | 'running'
    | 'verifying'
    | 'no_tasks';
  slug?: string;
  count?: number;
  remaining: number;
}

interface ActiveListEntry {
  name: string;
  state: 'active';
  completedTasks: number;
  totalTasks: number;
  startableLeaves: number | null;
  lastModified: Date;
  status: 'invalid-tasks' | 'no-tasks' | 'complete' | 'in-progress';
  attention: ChangeListAttention | null;
  priority?: OrgTaskPriority;
  invalidTasks?: InvalidTaskFileDiagnostic;
  pendingDecision?: PendingDecision;
  researchBlocker?: ResearchReverificationBlocker;
  next?: string;
}

type ListWarning =
  | { code: 'nested_change_directory'; name: string; nested: string[]; message: string }
  | { code: 'invalid_tasks_file'; name: string; path: string; message: string }
  | { code: 'invalid_lifecycle_metadata'; name: string; path: string; message: string };

function formatAttentionText(attention: ChangeListAttention | null): string {
  if (!attention) return '';
  const suffix = attention.remaining > 0 ? ` +${attention.remaining}` : '';
  switch (attention.code) {
    case 'invalid_tasks_file':
      return 'invalid tasks';
    case 'decision_pending':
      return 'decision pending';
    case 'reverification_needed':
      return 'reverification needed';
    case 'dependency_cycle':
      return 'dependency cycle';
    case 'depends_on':
      return `depends on ${attention.slug}${suffix}`;
    case 'blocked_by_aborted':
      return `blocked by ${attention.slug} (aborted)${suffix}`;
    case 'aborted':
      return `${attention.count} aborted${suffix}`;
    case 'waiting':
      return `${attention.count} waiting${suffix}`;
    case 'ready_to_archive':
      return 'ready to archive';
    case 'running':
      return `${attention.count} running`;
    case 'verifying':
      return `${attention.count} verifying`;
    case 'no_tasks':
      return 'no tasks';
  }
}

function deriveOrgTaskAttention(
  graph: OrgTaskGraph,
  runnable: OrgTaskRunnableResult,
  unsatisfiedVisibleDeps: readonly string[],
  hasUnsatisfiedDeps: boolean,
  completedTasks: number,
  totalTasks: number,
  startableLeaves: number | null
): ChangeListAttention | null {
  if (graph.cycleEdges.length > 0) {
    return { code: 'dependency_cycle', count: graph.cycleEdges.length, remaining: 0 };
  }
  if (unsatisfiedVisibleDeps.length > 0) {
    return {
      code: 'depends_on',
      slug: unsatisfiedVisibleDeps[0],
      remaining: unsatisfiedVisibleDeps.length - 1,
    };
  }
  const leafNodes = graph.nodes.filter((node) => node.role === 'leaf');
  const abortedLeaves = leafNodes.filter((node) => node.state === 'ABORTED');
  const waitingLeaves = leafNodes.filter((node) => node.state === 'WAITING');
  if (abortedLeaves.length > 0) {
    const abortedIds = new Set(abortedLeaves.map((node) => node.id));
    const blockingAbortedIds = new Set<string>();
    for (const blocked of runnable.blocked) {
      for (const blocker of blocked.blockedBy) {
        if (abortedIds.has(blocker.dependencyId)) {
          blockingAbortedIds.add(blocker.dependencyId);
        }
      }
    }
    const remaining = waitingLeaves.length > 0 ? 1 : 0;
    if (abortedLeaves.length === 1 && blockingAbortedIds.has(abortedLeaves[0]!.id)) {
      const target = abortedLeaves[0]!;
      return {
        code: 'blocked_by_aborted',
        slug: target.handle ?? target.id,
        remaining,
      };
    }
    return {
      code: 'aborted',
      count: abortedLeaves.length,
      remaining,
    };
  }
  if (waitingLeaves.length > 0) {
    return { code: 'waiting', count: waitingLeaves.length, remaining: 0 };
  }
  if (startableLeaves !== null && startableLeaves > 0) {
    return null;
  }
  if (totalTasks > 0 && completedTasks === totalTasks && !hasUnsatisfiedDeps) {
    return { code: 'ready_to_archive', count: 0, remaining: 0 };
  }
  const runningCount = leafNodes.filter((node) => node.state === 'DOING').length;
  if (runningCount > 0) {
    return { code: 'running', count: runningCount, remaining: 0 };
  }
  const verifyingCount = leafNodes.filter((node) => node.state === 'VERIFY').length;
  if (verifyingCount > 0) {
    return { code: 'verifying', count: verifyingCount, remaining: 0 };
  }
  if (totalTasks === 0) {
    return { code: 'no_tasks', count: 0, remaining: 0 };
  }
  return null;
}

function describeLifecycleIssue(status: Exclude<ChangeLifecycleMetadataStatus, { kind: 'valid' }>): string {
  return status.kind === 'missing'
    ? `missing ${path.basename(status.path)}`
    : status.problems.join('; ');
}

export async function listCommand(options: ListCommandOptions = {}): Promise<void> {
  const root = await resolveRootForCommand(options, {
    json: options.json,
    failurePayload: { changes: [], root: null },
    allowImplicitRoot: existsSync(path.join(process.cwd(), resolvePlanningDir(), 'project.md')),
  });
  if (!root) {
    return;
  }

  const sortOptions = ['recent', 'name', 'priority'] as const;
  type ListSort = (typeof sortOptions)[number];
  const rawSort = options.sort ?? 'recent';
  if (!sortOptions.includes(rawSort as ListSort)) {
    throw new Error(
      `Invalid --sort value '${rawSort}'; expected one of: ${sortOptions.join(', ')}.`
    );
  }
  const sort = rawSort as ListSort;

  let stateFilter: ChangeLifecycleState = 'active';
  if (options.state !== undefined) {
    if (!CHANGE_LIFECYCLE_STATES.includes(options.state as ChangeLifecycleState)) {
      throw new Error(
        `Invalid --state value '${options.state}'; expected one of: ${CHANGE_LIFECYCLE_STATES.join(', ')}.`
      );
    }
    stateFilter = options.state as ChangeLifecycleState;
  }

  if (options.state !== undefined && (options.archived || options.all)) {
    throw new Error('Cannot combine --state with --archived or --all.');
  }

  if (options.archived || options.all) {
    const coreList = new ListCommand();
    await coreList.execute(root.path, 'changes', {
      sort,
      json: options.json,
      archived: options.archived,
      all: options.all,
      ...(options.json ? { root: toRootOutput(root) } : {}),
    });
    return;
  }

  const activeDirNames = (await getAvailableChanges(root.path, root.changesDir)).sort((a, b) =>
    a.localeCompare(b)
  );
  const nestedFindings = await findNestedChanges(root.changesDir, activeDirNames);
  const nestedByName = new Map<string, NestedChangeFinding>(
    nestedFindings.map((finding) => [finding.name, finding])
  );

  FileSystemUtils.assertPathWithin(root.changesDir, root.archiveDir);
  const archiveEntries = await fs
    .readdir(root.archiveDir, { withFileTypes: true })
    .catch((error: unknown) => {
      if (isNodeErrorCode(error, 'ENOENT')) return [];
      throw error;
    });

  const liveStatuses = activeDirNames
    .filter((name) => !nestedByName.has(name))
    .map((name) => {
      const changeDir = path.join(root.changesDir, name);
      return { name, changeDir, status: readChangeLifecycleMetadata(changeDir) };
    });
  const archivedStatuses = archiveEntries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(({ name }) => {
      const changeDir = path.join(root.archiveDir, name);
      return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
    });

  const liveDirs = new Set(liveStatuses.map(({ changeDir }) => changeDir));
  const snapshot: ChangeSnapshot = buildChangeSnapshot([
    ...liveStatuses.map(({ changeDir, status }) => ({ changeDir, status })),
    ...archivedStatuses,
  ]);
  if (snapshot.conflicts.length > 0) {
    throw new Error(snapshot.conflicts.join('; '));
  }

  const warnings: ListWarning[] = nestedFindings.map((finding) => ({
    code: 'nested_change_directory',
    name: finding.name,
    nested: finding.nested,
    message: describeNestedChange(finding),
  }));
  for (const item of liveStatuses) {
    if (item.status.kind === 'valid') continue;
    warnings.push({
      code: 'invalid_lifecycle_metadata',
      name: item.name,
      path: item.status.path,
      message: describeLifecycleIssue(item.status),
    });
  }

  const visibleLiveEntries: ChangeSnapshotEntry[] = [];
  const visibleLiveSlugs = new Set<string>();
  const counts: ChangeListCounts = { active: 0, planning: 0, aborted: 0 };
  for (const entry of snapshot.bySlug.values()) {
    if (!liveDirs.has(entry.changeDir)) continue;
    visibleLiveEntries.push(entry);
    visibleLiveSlugs.add(entry.slug);
    if (entry.state === 'active') counts.active += 1;
    else if (entry.state === 'planning') counts.planning += 1;
    else if (entry.state === 'aborted') counts.aborted += 1;
  }

  const storeId = isStoreSelectedRoot(root) ? root.storeId : undefined;
  if (stateFilter !== 'active') {
    const planningRoot = path.dirname(root.changesDir);
    const matchingEntries = Array.from(snapshot.bySlug.values()).filter((entry) => {
      if (entry.state !== stateFilter) return false;
      return stateFilter === 'completed' || stateFilter === 'cancelled'
        ? true
        : liveDirs.has(entry.changeDir);
    });
    const stateResults: Array<{
      name: string;
      state: ChangeLifecycleState;
      lastModified: Date;
      priority?: OrgTaskPriority;
      archivePath?: string;
    }> = [];
    for (const entry of matchingEntries) {
      const isArchived = !liveDirs.has(entry.changeDir);
      const lastModified = await getChangeLastModified(entry.changeDir, isArchived);
      let priority: OrgTaskPriority | undefined;
      if (sort === 'priority') {
        const marker = readChangePriorityMarker(entry.changeDir);
        if (marker.invalidReason) {
          throw new Error(formatInvalidChangePriorityMessage(entry.slug, marker.invalidReason));
        }
        if (marker.declared) priority = marker.priority;
      }
      const archivePath = isArchived
        ? FileSystemUtils.toPosixPath(path.relative(planningRoot, entry.changeDir))
        : undefined;
      stateResults.push({
        name: entry.slug,
        state: entry.state,
        lastModified,
        ...(priority !== undefined ? { priority } : {}),
        ...(archivePath !== undefined ? { archivePath } : {}),
      });
    }
    if (sort === 'recent') {
      stateResults.sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
    } else if (sort === 'priority') {
      stateResults.sort((a, b) => {
        const rankDiff = getOrgTaskPriorityRank(a.priority) - getOrgTaskPriorityRank(b.priority);
        return rankDiff !== 0 ? rankDiff : a.name.localeCompare(b.name);
      });
    } else {
      stateResults.sort((a, b) => a.name.localeCompare(b.name));
    }

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            changes: stateResults.map((entry) => ({
              name: entry.name,
              state: entry.state,
              lastModified: entry.lastModified.toISOString(),
              ...(sort === 'priority' && entry.priority !== undefined
                ? { priority: entry.priority }
                : {}),
              ...(entry.archivePath !== undefined ? { archivePath: entry.archivePath } : {}),
            })),
            counts,
            ...(warnings.length > 0 ? { warnings } : {}),
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }

    const headerLabel = `${stateFilter.toUpperCase()} CHANGE`;
    const isTerminal = stateFilter === 'completed' || stateFilter === 'cancelled';
    const nameWidth = Math.max(headerLabel.length, ...stateResults.map((row) => row.name.length));
    const stateWidth = Math.max('STATE'.length, ...stateResults.map((row) => row.state.length));
    console.log(
      isTerminal
        ? `${headerLabel.padEnd(nameWidth)}   ${'STATE'.padEnd(stateWidth)}   ARCHIVE`.trimEnd()
        : `${headerLabel.padEnd(nameWidth)}   STATE`.trimEnd()
    );
    for (const row of stateResults) {
      console.log(
        isTerminal
          ? `${row.name.padEnd(nameWidth)}   ${row.state.padEnd(stateWidth)}   ${row.archivePath ?? ''}`.trimEnd()
          : `${row.name.padEnd(nameWidth)}   ${row.state}`.trimEnd()
      );
    }
    console.log('');
    console.log(
      `Active: ${counts.active} · Planning: ${counts.planning} · Aborted: ${counts.aborted}  (--state <state>)`
    );
    for (const warning of warnings) {
      console.log('');
      if (warning.code === 'nested_change_directory') {
        console.log(`Warning: ${warning.message}`);
      } else if (warning.code === 'invalid_tasks_file') {
        console.log(`Warning: ${warning.name}: invalid tasks file: ${warning.message}`);
      } else {
        console.log(`Warning: ${warning.name}: invalid lifecycle metadata: ${warning.message}`);
      }
    }
    return;
  }

  let projectConfig = null;
  try {
    projectConfig = readProjectConfig(root.path);
  } catch {
    projectConfig = null;
  }
  const caches = {
    schemaGlob: new Map<string, string | undefined>(),
    schemaObjects: new Map(),
    changeSchemas: new Map<string, string>(),
    projectConfig,
  };

  const activeTargets = visibleLiveEntries.filter((entry) => entry.state === 'active');
  const results: ActiveListEntry[] = [];
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < activeTargets.length) {
      const entry = activeTargets[nextIndex]!;
      nextIndex += 1;
      const lastModified = await getChangeLastModified(entry.changeDir, false);
      let priority: OrgTaskPriority | undefined;
      if (sort === 'priority') {
        const marker = readChangePriorityMarker(entry.changeDir);
        if (marker.invalidReason) {
          throw new Error(formatInvalidChangePriorityMessage(entry.slug, marker.invalidReason));
        }
        if (marker.declared) priority = marker.priority;
      }

      const unsatisfiedVisibleDeps: string[] = [];
      let hasUnsatisfiedDeps = false;
      for (const depId of entry.metadata.depends_on ?? []) {
        const outcome = resolveDependency(snapshot, depId);
        if (outcome.kind !== 'satisfied') {
          hasUnsatisfiedDeps = true;
        }
        if (outcome.kind === 'blocked' && visibleLiveSlugs.has(outcome.upstream.slug)) {
          unsatisfiedVisibleDeps.push(outcome.upstream.slug);
        }
      }

      let pendingDecision: PendingDecision | undefined;
      let researchBlocker: ResearchReverificationBlocker | undefined;
      let next: string | undefined;
      const decisions = readChangeDecisions(entry.changeDir);
      if (decisions?.pending) {
        pendingDecision = {
          question: decisions.pending.question,
          options: decisions.pending.options,
        };
        next = resolveNextStep({
          changeName: entry.slug,
          artifactStatuses: [],
          allArtifactsComplete: false,
          ...(storeId ? { storeId } : {}),
          pendingDecision,
        })?.sentence;
      } else {
        const foundResearchBlocker = resolveResearchReverificationBlocker({
          projectRoot: root.path,
          projectConfig,
          changeDir: entry.changeDir,
        });
        if (foundResearchBlocker) {
          researchBlocker = foundResearchBlocker;
          next = resolveNextStep({
            changeName: entry.slug,
            artifactStatuses: [],
            allArtifactsComplete: false,
            ...(storeId ? { storeId } : {}),
            researchBlocker,
          })?.sentence;
        }
      }

      let completedTasks = 0;
      let totalTasks = 0;
      let startableLeaves: number | null = 0;
      let invalidTasks: InvalidTaskFileDiagnostic | undefined;
      let attention: ChangeListAttention | null = null;

      const isOrg = resolveSchemaArtifactFormat(entry.metadata.schema, root.path) === 'org';
      if (isOrg) {
        const taskFiles = resolveTaskFilesForChange(entry.changeDir, root.path);
        const sourcePath = taskFiles[0] ?? path.join(entry.changeDir, 'tasks.org');
        let content: string | undefined;
        try {
          content = await fs.readFile(sourcePath, 'utf-8');
        } catch (error) {
          if (!isNodeErrorCode(error, 'ENOENT')) {
            invalidTasks = {
              path: sourcePath,
              message: error instanceof Error ? error.message : String(error),
            };
          }
        }
        if (invalidTasks) {
          startableLeaves = null;
          attention = { code: 'invalid_tasks_file', count: 1, remaining: 0 };
        } else if (content !== undefined) {
          try {
            const doc = parseOrgTasksDocument(content, sourcePath, {
              expectedTaskModel: entry.metadata.task_model ?? DEFAULT_CHANGE_TASK_MODEL,
            });
            const graph = projectOrgTaskGraph(doc);
            const runnable = selectRunnableOrgTasks(graph);
            const leafNodes = graph.nodes.filter((node) => node.role === 'leaf');
            completedTasks = leafNodes.filter((node) => node.delivery.closed).length;
            totalTasks = leafNodes.length;
            startableLeaves =
              graph.cycleEdges.length > 0
                ? null
                : hasUnsatisfiedDeps
                  ? 0
                  : runnable.startable.length;
            attention = pendingDecision
              ? { code: 'decision_pending', remaining: 0 }
              : researchBlocker
                ? { code: 'reverification_needed', remaining: 0 }
                : deriveOrgTaskAttention(
                    graph,
                    runnable,
                    unsatisfiedVisibleDeps,
                    hasUnsatisfiedDeps,
                    completedTasks,
                    totalTasks,
                    startableLeaves
                  );
          } catch (error) {
            invalidTasks = {
              path: sourcePath,
              message: error instanceof Error ? error.message : String(error),
            };
            startableLeaves = null;
            attention = { code: 'invalid_tasks_file', count: 1, remaining: 0 };
          }
        } else {
          startableLeaves = 0;
          attention = pendingDecision
            ? { code: 'decision_pending', remaining: 0 }
            : researchBlocker
              ? { code: 'reverification_needed', remaining: 0 }
              : unsatisfiedVisibleDeps.length > 0
                ? {
                    code: 'depends_on',
                    slug: unsatisfiedVisibleDeps[0],
                    remaining: unsatisfiedVisibleDeps.length - 1,
                  }
                : { code: 'no_tasks', count: 0, remaining: 0 };
        }
      } else {
        const listed = await getListedTaskProgress(
          root.changesDir,
          entry.slug,
          root.path,
          caches
        );
        completedTasks = listed.completed;
        totalTasks = listed.total;
        startableLeaves = null;
        if (listed.invalid) {
          invalidTasks = listed.invalid;
          attention = { code: 'invalid_tasks_file', count: 1, remaining: 0 };
        } else if (pendingDecision) {
          attention = { code: 'decision_pending', remaining: 0 };
        } else if (researchBlocker) {
          attention = { code: 'reverification_needed', remaining: 0 };
        } else if (unsatisfiedVisibleDeps.length > 0) {
          attention = {
            code: 'depends_on',
            slug: unsatisfiedVisibleDeps[0],
            remaining: unsatisfiedVisibleDeps.length - 1,
          };
        } else if (totalTasks > 0 && completedTasks === totalTasks && !hasUnsatisfiedDeps) {
          attention = { code: 'ready_to_archive', count: 0, remaining: 0 };
        }
      }

      if (invalidTasks) {
        warnings.push({
          code: 'invalid_tasks_file',
          name: entry.slug,
          path: invalidTasks.path,
          message: invalidTasks.message,
        });
      }

      const status: ActiveListEntry['status'] = invalidTasks
        ? 'invalid-tasks'
        : totalTasks === 0
          ? 'no-tasks'
          : completedTasks === totalTasks
            ? 'complete'
            : 'in-progress';

      results.push({
        name: entry.slug,
        state: 'active',
        completedTasks,
        totalTasks,
        startableLeaves,
        lastModified,
        status,
        attention,
        ...(priority !== undefined ? { priority } : {}),
        ...(invalidTasks ? { invalidTasks } : {}),
        ...(pendingDecision ? { pendingDecision } : {}),
        ...(researchBlocker ? { researchBlocker } : {}),
        ...(next ? { next } : {}),
      });
    }
  };

  const workerCount = Math.min(8, Math.max(1, activeTargets.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (sort === 'recent') {
    results.sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());
  } else if (sort === 'priority') {
    results.sort((a, b) => {
      const rankDiff = getOrgTaskPriorityRank(a.priority) - getOrgTaskPriorityRank(b.priority);
      return rankDiff !== 0 ? rankDiff : a.name.localeCompare(b.name);
    });
  } else {
    results.sort((a, b) => a.name.localeCompare(b.name));
  }

  const firstBlockerNext = results
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .find((entry) => entry.next)?.next;

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          changes: results.map((entry) => ({
            name: entry.name,
            state: entry.state,
            completedTasks: entry.completedTasks,
            totalTasks: entry.totalTasks,
            startableLeaves: entry.startableLeaves,
            lastModified: entry.lastModified.toISOString(),
            status: entry.status,
            attention: entry.attention,
            ...(sort === 'priority' && entry.priority !== undefined
              ? { priority: entry.priority }
              : {}),
            ...(entry.invalidTasks ? { invalidTasks: entry.invalidTasks } : {}),
            ...(entry.pendingDecision ? { pendingDecision: entry.pendingDecision } : {}),
            ...(entry.researchBlocker ? { researchBlocker: entry.researchBlocker } : {}),
            ...(entry.next ? { next: entry.next } : {}),
          })),
          counts,
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(firstBlockerNext ? { next: firstBlockerNext } : {}),
          root: toRootOutput(root),
        },
        null,
        2
      )
    );
    return;
  }

  const rows = results.map((entry) => ({
    name: entry.name,
    progress: entry.invalidTasks ? 'invalid tasks' : `${entry.completedTasks}/${entry.totalTasks}`,
    startable: entry.startableLeaves === null ? '—' : String(entry.startableLeaves),
    attention: formatAttentionText(entry.attention),
  }));
  const nameWidth = Math.max('ACTIVE CHANGE'.length, ...rows.map((row) => row.name.length));
  const progressWidth = Math.max('PROGRESS'.length, ...rows.map((row) => row.progress.length));
  const startableWidth = Math.max('STARTABLE'.length, ...rows.map((row) => row.startable.length));
  console.log(
    `${'ACTIVE CHANGE'.padEnd(nameWidth)}   ${'PROGRESS'.padEnd(progressWidth)}   ${'STARTABLE'.padEnd(startableWidth)}   ATTENTION`.trimEnd()
  );
  for (const row of rows) {
    console.log(
      `${row.name.padEnd(nameWidth)}   ${row.progress.padEnd(progressWidth)}   ${row.startable.padEnd(startableWidth)}   ${row.attention}`.trimEnd()
    );
  }
  console.log('');
  console.log(
    `Active: ${counts.active} · Planning: ${counts.planning} · Aborted: ${counts.aborted}  (--state <state>)`
  );
  for (const warning of warnings) {
    console.log('');
    if (warning.code === 'nested_change_directory') {
      console.log(`Warning: ${warning.message}`);
    } else if (warning.code === 'invalid_tasks_file') {
      console.log(`Warning: ${warning.name}: invalid tasks file: ${warning.message}`);
    } else {
      console.log(`Warning: ${warning.name}: invalid lifecycle metadata: ${warning.message}`);
    }
  }
  if (firstBlockerNext) {
    console.log('');
    console.log(`Next: ${firstBlockerNext}`);
  }
}
