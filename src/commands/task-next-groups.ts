import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  buildChangeSnapshot,
  readChangeLifecycleMetadata,
  resolveDependency,
  type ChangeSnapshot,
  type ChangeSnapshotEntry,
} from '../core/change-metadata/lifecycle.js';
import { DEFAULT_CHANGE_TASK_MODEL } from '../core/change-metadata/schema.js';
import { isNodeErrorCode } from '../core/file-state.js';
import { FileSystemUtils } from '../utils/file-system.js';
import { readChangeDecisions } from '../core/change-decisions.js';
import {
  projectOrgTaskGraph,
  projectPendingDecisions,
  selectRunnableOrgTasks,
  type PendingDecisionSummary,
} from '../core/org-task-graph.js';
import {
  loadOrgTaskCrossChangeProject,
} from '../core/org-task-cross-change.js';
import type { OrgTaskExecutionGraph } from '../core/org-task-execution.js';
import { parseOrgTasksDocument, type OrgTasksDocument } from '../core/parsers/org-tasks.js';
import { assertDispatchPriorities } from '../core/parsers/org-task-priority.js';
import { resolveRootForCommand, toRootOutput } from '../core/root-selection.js';
import { getAvailableChanges } from './workflow/shared.js';
import {
  findTaskNextFileOverlapWarnings,
  selectTaskNextCandidates,
  type TaskNextFileClaim,
  type TaskNextFileOverlapWarning,
} from './task-next-candidates.js';

export interface VisibleTaskNextChange {
  doc: OrgTasksDocument;
  visibleTaskIds: ReadonlySet<string>;
  execution?: OrgTaskExecutionGraph;
  pendingDecisions?: PendingDecisionSummary[];
}

interface TaskNextGroup {
  change: string;
  tasks: ReturnType<typeof selectTaskNextCandidates>;
  warnings?: TaskNextFileOverlapWarning[];
  state?: 'blocked';
  reason?: 'decision_pending';
  pendingDecisions?: PendingDecisionSummary[];
}

export async function selectTaskNextGroups(
  snapshot: ChangeSnapshot,
  visibleChanges: ReadonlySet<string>,
  loadChange: (entry: ChangeSnapshotEntry) => Promise<VisibleTaskNextChange>,
  requestedChanges?: readonly string[]
): Promise<TaskNextGroup[]> {
  const groups: TaskNextGroup[] = [];
  const startableFileClaims: TaskNextFileClaim[] = [];
  for (const change of requestedChanges ?? [...visibleChanges].sort()) {
    const entry = snapshot.bySlug.get(change);
    if (!visibleChanges.has(change) || !entry || entry.state !== 'active') continue;
    const eligible = (entry.metadata.depends_on ?? []).every(
      (id) => resolveDependency(snapshot, id).kind === 'satisfied'
    );
    let tasks: TaskNextGroup['tasks'] = [];
    let pendingDecisions: PendingDecisionSummary[] | undefined;
    if (eligible) {
      const { doc, visibleTaskIds, execution, pendingDecisions: loadedPending } =
        await loadChange(entry);
      tasks = selectTaskNextCandidates(doc, visibleTaskIds, execution);
      const tasksByHandle = new Map(
        doc.tasks.flatMap(({ task }) =>
          task.handle ? [[task.handle, task] as const] : []
        )
      );
      for (const { task } of tasks) {
        const sourceTask = tasksByHandle.get(task);
        if (!sourceTask) continue;
        startableFileClaims.push({
          change,
          task,
          ...(sourceTask.files ? { files: sourceTask.files } : {}),
        });
      }
      if (loadedPending && loadedPending.length > 0) {
        pendingDecisions = loadedPending;
      }
    }
    if (requestedChanges !== undefined || tasks.length > 0 || pendingDecisions !== undefined) {
      groups.push({
        change,
        tasks,
        ...(pendingDecisions !== undefined
          ? {
              state: 'blocked' as const,
              reason: 'decision_pending' as const,
              pendingDecisions,
            }
          : {}),
      });
    }
  }
  const warnings = findTaskNextFileOverlapWarnings(startableFileClaims);
  if (warnings.length === 0) return groups;
  const warningsByTask = new Map<string, TaskNextFileOverlapWarning[]>();
  for (const warning of warnings) {
    for (const reference of warning.tasks) {
      const key = `${reference.change}\u0000${reference.task}`;
      const entries = warningsByTask.get(key);
      if (entries) entries.push(warning);
      else warningsByTask.set(key, [warning]);
    }
  }
  return groups.map((group) => {
    const groupWarnings: TaskNextFileOverlapWarning[] = [];
    for (const { task } of group.tasks) {
      const entries = warningsByTask.get(`${group.change}\u0000${task}`) ?? [];
      for (const warning of entries) {
        if (!groupWarnings.includes(warning)) groupWarnings.push(warning);
      }
    }
    return groupWarnings.length > 0 ? { ...group, warnings: groupWarnings } : group;
  });
}

function describeTaskNextFileOverlap(warning: TaskNextFileOverlapWarning): string {
  const [first, second] = warning.tasks;
  const taskList =
    first.change === second.change
      ? `${first.task} and ${second.task} in change ${first.change}`
      : `${first.task} in change ${first.change} and ${second.task} in change ${second.change}`;
  return `Warning: startable tasks ${taskList} overlap on :FILES: ${warning.files.join(', ')}; both remain startable.`;
}

export async function taskNextGroupsCommand(
  options: { cwd?: string; store?: string; json?: boolean },
  requestedChanges: readonly string[] | undefined,
  resolveTasks: (changeDir: string, slug: string, schema: string, rootPath: string) => string
): Promise<void> {
  const root = await resolveRootForCommand(options, { json: options.json });
  if (!root) return;
  const directoryNames = (await getAvailableChanges(root.path, root.changesDir)).sort();
  FileSystemUtils.assertPathWithin(root.changesDir, root.archiveDir);
  const archiveEntries = await fs.readdir(root.archiveDir, { withFileTypes: true }).catch((error: unknown) => {
    if (isNodeErrorCode(error, 'ENOENT')) return [];
    throw error;
  });
  const readEntry = (parent: string, name: string) => {
    const changeDir = path.join(parent, name);
    return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
  };
  const live = directoryNames.map((name) => readEntry(root.changesDir, name));
  const archived = archiveEntries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(({ name }) => readEntry(root.archiveDir, name));
  const liveDirs = new Set(live.map(({ changeDir }) => changeDir));
  const snapshot = buildChangeSnapshot([...live, ...archived]);
  if (snapshot.conflicts.length) throw new Error(snapshot.conflicts.join('; '));
  const visible = new Set([...snapshot.bySlug.values()]
    .filter(({ changeDir }) => liveDirs.has(changeDir)).map(({ slug }) => slug));
  const selected = requestedChanges && new Set(requestedChanges);
  for (const { changeDir, status } of live) {
    if (status.kind === 'valid' || !selected?.has(path.basename(changeDir))) continue;
    if (status.kind === 'missing') {
      throw new Error(`Missing Change lifecycle metadata ${status.path}; migrate the Change metadata before using this query.`);
    }
    throw new Error(`${status.path}: ${status.problems.join('; ')}`);
  }
  if (requestedChanges) {
    for (const slug of requestedChanges) {
      if (!visible.has(slug)) throw new Error(`Change '${slug}' is unavailable in this planning root.`);
    }
  }
  const crossChangeProject = await loadOrgTaskCrossChangeProject(root);
  const groups = await selectTaskNextGroups(snapshot, visible, async ({ changeDir, slug, metadata }) => {
    const sourcePath = resolveTasks(changeDir, slug, metadata.schema, root.path);
    const doc = parseOrgTasksDocument(await fs.readFile(sourcePath, 'utf8'), sourcePath, {
      expectedTaskModel: metadata.task_model ?? DEFAULT_CHANGE_TASK_MODEL,
    });
    assertDispatchPriorities(doc);
    const execution = crossChangeProject.executionFor(slug);
    const graph = projectOrgTaskGraph(doc, execution ? { execution } : {});
    const runnable = selectRunnableOrgTasks(graph);
    const decisions = readChangeDecisions(changeDir);
    const pendingDecisions = projectPendingDecisions(graph, runnable, decisions).pendingDecisions;
    return {
      doc,
      visibleTaskIds: new Set(doc.tasks.map(({ task }) => task.id)),
      ...(execution ? { execution } : {}),
      ...(pendingDecisions.length > 0 ? { pendingDecisions } : {}),
    };
  }, requestedChanges);
  const planningChanges = (requestedChanges ?? [])
    .filter((slug, index, all) => all.indexOf(slug) === index)
    .filter((slug) => {
      const entry = snapshot.bySlug.get(slug);
      return entry?.state === 'planning' && liveDirs.has(entry.changeDir);
    });
  const planningNext =
    planningChanges.length === 1
      ? `Change '${planningChanges[0]}' is in planning; run 'tspec change activate ${planningChanges[0]}'.`
      : undefined;
  if (options.json) {
    const singlePending =
      requestedChanges?.length === 1 && groups[0]?.pendingDecisions?.length
        ? groups[0].pendingDecisions
        : undefined;
    console.log(
      JSON.stringify(
        {
          ...(singlePending
            ? {
                state: 'blocked',
                reason: 'decision_pending',
                pendingDecisions: singlePending,
              }
            : {}),
          ...(planningNext ? { next: planningNext } : {}),
          groups,
          root: toRootOutput(root),
        },
        null,
        2
      )
    );
    return;
  }
  const blocks = groups.map(({ change, tasks, pendingDecisions, warnings }) => {
    const width = Math.max(4, ...tasks.map(({ task }) => task.length));
    const pendingLines = (pendingDecisions ?? []).map((summary) => {
      const queueSuffix = summary.needs_you_id ? ` needs_you_id=${summary.needs_you_id}` : '';
      return `Pending decision: ${summary.node_id} (${summary.title}) [${summary.blocker_source}, decider=${summary.decider}, status=${summary.decider_status}${queueSuffix}]`;
    });
    const warningLines = (warnings ?? []).map(describeTaskNextFileOverlap);
    return [
      `CHANGE ${change}`,
      `${'TASK'.padEnd(width)}  TITLE`,
      ...(tasks.length ? tasks.map(({ task, title }) => `${task.padEnd(width)}  ${title}`) : ['No startable tasks']),
      ...warningLines,
      ...pendingLines,
    ].join('\n');
  });
  console.log(blocks.length ? blocks.join('\n\n') : 'No startable tasks');
  for (const slug of planningChanges) {
    console.log(`Next: Change '${slug}' is in planning; run 'tspec change activate ${slug}'.`);
  }
  if (groups.some(({ tasks }) => tasks.length > 0)) {
    console.log('Next: tspec task next --start --change <name> --role <role>');
  }
}
