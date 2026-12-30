import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  buildChangeSnapshot,
  canonicalId,
  readChangeLifecycleMetadata,
  type ChangeLifecycleState,
  type ChangeSnapshotEntry,
} from './change-metadata/lifecycle.js';
import { DEFAULT_CHANGE_TASK_MODEL } from './change-metadata/schema.js';
import { isKebabId } from './id.js';
import {
  buildOrgTaskDependencyDeclarations,
  resolveOrgTaskDependencyValue,
} from './org-task-dependencies.js';
import {
  evaluateOrgTaskExecution,
  type OrgTaskEntryBlockReason,
  type OrgTaskExecutionGraph,
  type OrgTaskExecutionNode,
  type OrgTaskExternalDependencyResolution,
  type OrgTaskExternalDependencyResolver,
} from './org-task-execution.js';
import {
  parseOrgTasksDocument,
  type OrgTask,
  type OrgTaskStructure,
  type OrgTasksDocument,
} from './parsers/org-tasks.js';
import { isNodeErrorCode } from './file-state.js';
import { resolveSchemaArtifactFormat } from '../utils/change-utils.js';
import { resolveTaskFilesForChange } from '../utils/task-progress.js';
import { FileSystemUtils } from '../utils/file-system.js';
import type { ResolvedOpenSpecRoot } from './root-selection.js';

export interface OrgTaskCrossChangeIssue {
  level: 'ERROR';
  path: string;
  line: number;
  message: string;
}

export interface OrgTaskCrossChangeTarget {
  dependencyId: string;
  kind: 'task' | 'change' | 'unknown';
  changeSlug?: string;
  changeId?: string;
  taskId?: string;
  taskHandle?: string;
  taskTitle?: string;
  taskState?: string;
  changeState?: ChangeLifecycleState;
  satisfied: boolean;
  reason: Extract<OrgTaskEntryBlockReason, 'not_delivered' | 'unknown' | 'cycle'>;
}

interface LoadedChange {
  entry: ChangeSnapshotEntry;
  sourcePath: string;
  doc?: OrgTasksDocument;
  tasksById: Map<string, OrgTaskStructure>;
  tasksByHandle: Map<string, OrgTaskStructure>;
  orgTasksById: Map<string, OrgTask>;
  orgTasksByHandle: Map<string, OrgTask>;
}

type DeclarationLookup =
  | { kind: 'local' }
  | {
      kind: 'task';
      change: LoadedChange;
      task: OrgTaskStructure;
      dependencyId: string;
    }
  | {
      kind: 'change';
      change: ChangeSnapshotEntry;
      dependencyId: string;
    }
  | {
      kind: 'unknown';
      dependencyId: string;
      detail: string;
    }
  | {
      kind: 'ambiguous';
      dependencyId: string;
      detail: string;
    };

interface CycleEdge {
  from: string;
  to: string;
  crossChange: boolean;
}

interface CycleIssue {
  message: string;
  taskKeys: Set<string>;
  changeKeys: Set<string>;
}

interface CrossChangeAnalysis {
  optimisticExecutions: Map<string, OrgTaskExecutionGraph>;
  actualExecutions: Map<string, OrgTaskExecutionGraph>;
  cycleIssues: CycleIssue[];
  cycleTaskKeys: Set<string>;
  cycleChangeKeys: Set<string>;
}

export interface OrgTaskCrossChangeProject {
  root: ResolvedOpenSpecRoot;
  changes: readonly LoadedChange[];
  bySlug: ReadonlyMap<string, LoadedChange>;
  byId: ReadonlyMap<string, ChangeSnapshotEntry>;
  issuesFor: (changeDir: string) => OrgTaskCrossChangeIssue[];
  resolverFor: (changeSlug: string) => OrgTaskExternalDependencyResolver | undefined;
  executionFor: (changeSlug: string) => OrgTaskExecutionGraph | undefined;
  docFor: (changeSlug: string) => OrgTasksDocument | undefined;
  targetFor: (changeSlug: string, declaration: string) => OrgTaskCrossChangeTarget | undefined;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}

function isExternalDeclaration(declaration: string): boolean {
  if (declaration.startsWith('tag:') || declaration.startsWith('id:') || declaration.startsWith('task:')) {
    return false;
  }
  return declaration.includes('/') || isUuid(declaration);
}

function sourcePathFor(changeDir: string, rootPath: string): string {
  const files = resolveTaskFilesForChange(changeDir, rootPath).filter(
    (file) => path.extname(file).toLowerCase() === '.org'
  );
  return files[0] ?? path.join(changeDir, 'tasks.org');
}

async function listArchiveEntries(archiveDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(archiveDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
  } catch (error) {
    if (isNodeErrorCode(error, 'ENOENT')) return [];
    throw error;
  }
}

async function listLiveChanges(changesDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(changesDir, { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name !== 'archive' &&
          !entry.name.startsWith('.')
      )
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
  } catch (error) {
    if (isNodeErrorCode(error, 'ENOENT')) return [];
    throw error;
  }
}

function taskKey(changeSlug: string, taskId: string): string {
  return `task:${changeSlug}/${taskId}`;
}

function changeKey(changeId: string): string {
  return `change:${canonicalId(changeId)}`;
}

function externalDependencyId(kind: 'task' | 'change', id: string, changeSlug?: string): string {
  return kind === 'task' ? `${changeSlug}/${id}` : id;
}

function taskAncestors(change: LoadedChange, taskId: string): OrgTaskStructure[] {
  const structures: OrgTaskStructure[] = [];
  const seen = new Set<string>();
  let current = change.tasksById.get(taskId);
  while (current?.task.parentId !== undefined && !seen.has(current.task.parentId)) {
    seen.add(current.task.parentId);
    const parent = change.tasksById.get(current.task.parentId);
    if (!parent) break;
    structures.push(parent);
    current = parent;
  }
  return structures;
}

function resolveCrossTaskSelector(
  change: LoadedChange,
  selector: string
): OrgTaskStructure | undefined {
  if (selector.startsWith('id:')) {
    return change.tasksById.get(selector.slice(3));
  }
  if (selector.startsWith('task:')) {
    return change.tasksByHandle.get(selector.slice(5));
  }
  return change.tasksById.get(selector) ?? change.tasksByHandle.get(selector);
}

function lookupDeclaration(
  source: LoadedChange,
  declaration: string,
  bySlug: ReadonlyMap<string, LoadedChange>,
  byId: ReadonlyMap<string, ChangeSnapshotEntry>,
  tasksById: ReadonlyMap<string, LoadedChange[]>,
): DeclarationLookup {
  const local = resolveOrgTaskDependencyValue(
    declaration,
    source.orgTasksById,
    source.orgTasksByHandle
  );
  if (local.type === 'tag' || local.targetId !== undefined) return { kind: 'local' };
  if (!isExternalDeclaration(declaration)) return { kind: 'local' };

  if (declaration.includes('/')) {
    const slash = declaration.indexOf('/');
    const changeSlug = declaration.slice(0, slash);
    const taskSelector = declaration.slice(slash + 1);
    if (
      slash === -1 ||
      declaration.indexOf('/', slash + 1) !== -1 ||
      !isKebabId(changeSlug) ||
      taskSelector.length === 0
    ) {
      return {
        kind: 'unknown',
        dependencyId: declaration,
        detail: `expected <change-slug>/<task-id> or <change-slug>/<task-handle>, got '${declaration}'`,
      };
    }
    const targetChange = bySlug.get(changeSlug);
    if (!targetChange) {
      return {
        kind: 'unknown',
        dependencyId: declaration,
        detail: `Change '${changeSlug}' does not exist`,
      };
    }
    const targetTask = resolveCrossTaskSelector(targetChange, taskSelector);
    if (!targetTask) {
      return {
        kind: 'unknown',
        dependencyId: declaration,
        detail: `Task '${taskSelector}' does not exist in Change '${changeSlug}'`,
      };
    }
    return {
      kind: 'task',
      change: targetChange,
      task: targetTask,
      dependencyId: externalDependencyId('task', targetTask.task.id, targetChange.entry.slug),
    };
  }

  const id = canonicalId(declaration);
  const taskMatches = tasksById.get(id) ?? [];
  const changeMatch = byId.get(id);
  if (taskMatches.length > 0 && changeMatch !== undefined) {
    return {
      kind: 'ambiguous',
      dependencyId: declaration,
      detail: `UUID '${declaration}' identifies both a Task and Change '${changeMatch.slug}'`,
    };
  }
  if (taskMatches.length > 1) {
    return {
      kind: 'ambiguous',
      dependencyId: declaration,
      detail: `Task UUID '${declaration}' occurs in Changes ${taskMatches.map((entry) => entry.entry.slug).join(', ')}`,
    };
  }
  if (taskMatches[0]) {
    const match = taskMatches[0];
    const task = match.tasksById.get(id);
    if (!task) {
      return {
        kind: 'unknown',
        dependencyId: declaration,
        detail: `Task UUID '${declaration}' has no parsable task record`,
      };
    }
    return {
      kind: 'task',
      change: match,
      task,
      dependencyId: externalDependencyId('task', task.task.id, match.entry.slug),
    };
  }
  if (changeMatch) {
    return {
      kind: 'change',
      change: changeMatch,
      dependencyId: changeMatch.id,
    };
  }
  return {
    kind: 'unknown',
    dependencyId: declaration,
    detail: `UUID '${declaration}' does not match any Task or Change`,
  };
}

function effectiveExternalReferences(
  change: LoadedChange,
  structure: OrgTaskStructure,
  bySlug: ReadonlyMap<string, LoadedChange>,
  byId: ReadonlyMap<string, ChangeSnapshotEntry>,
  tasksById: ReadonlyMap<string, LoadedChange[]>
): DeclarationLookup[] {
  return [structure, ...taskAncestors(change, structure.task.id)].flatMap((source) =>
    source.task.dependencies.map((declaration) =>
      lookupDeclaration(change, declaration, bySlug, byId, tasksById)
    )
  ).filter((entry) => entry.kind !== 'local');
}

function satisfyingExternalResolver(
  change: LoadedChange,
  bySlug: ReadonlyMap<string, LoadedChange>,
  byId: ReadonlyMap<string, ChangeSnapshotEntry>,
  tasksById: ReadonlyMap<string, LoadedChange[]>
): OrgTaskExternalDependencyResolver {
  return (_sourceTaskId, declaration) => {
    const lookup = lookupDeclaration(change, declaration, bySlug, byId, tasksById);
    if (lookup.kind === 'local') return undefined;
    if (lookup.kind === 'task' || lookup.kind === 'change') {
      return {
        dependencyId: lookup.dependencyId,
        satisfied: true,
        reason: 'not_delivered',
      };
    }
    return {
      dependencyId: lookup.dependencyId,
      satisfied: false,
      reason: 'unknown',
    };
  };
}

function dependencyEdgesForTask(
  change: LoadedChange,
  structure: OrgTaskStructure,
  bySlug: ReadonlyMap<string, LoadedChange>,
  byId: ReadonlyMap<string, ChangeSnapshotEntry>,
  tasksById: ReadonlyMap<string, LoadedChange[]>
): CycleEdge[] {
  const edges: CycleEdge[] = [];
  for (const source of [structure, ...taskAncestors(change, structure.task.id)]) {
    const declarations = buildOrgTaskDependencyDeclarations(change.doc!).bySourceTaskId.get(
      source.task.id
    ) ?? [];
    for (const declaration of declarations) {
      if (declaration.type === 'tag') {
        for (const memberId of declaration.memberIds) {
          edges.push({
            from: taskKey(change.entry.slug, structure.task.id),
            to: taskKey(change.entry.slug, memberId),
            crossChange: false,
          });
        }
        continue;
      }
      if (declaration.targetId !== undefined) {
        edges.push({
          from: taskKey(change.entry.slug, structure.task.id),
          to: taskKey(change.entry.slug, declaration.targetId),
          crossChange: false,
        });
        continue;
      }
      const lookup = lookupDeclaration(change, declaration.declaration, bySlug, byId, tasksById);
      if (lookup.kind === 'task') {
        edges.push({
          from: taskKey(change.entry.slug, structure.task.id),
          to: taskKey(lookup.change.entry.slug, lookup.task.task.id),
          crossChange: true,
        });
      } else if (lookup.kind === 'change') {
        edges.push({
          from: taskKey(change.entry.slug, structure.task.id),
          to: changeKey(lookup.change.id),
          crossChange: true,
        });
      }
    }
  }
  return edges;
}

function stronglyConnectedComponents(
  nodes: readonly string[],
  edges: readonly CycleEdge[]
): string[][] {
  const adjacency = new Map<string, string[]>();
  const reverse = new Map<string, string[]>();
  for (const node of nodes) {
    adjacency.set(node, []);
    reverse.set(node, []);
  }
  for (const edge of edges) {
    if (!adjacency.has(edge.from) || !adjacency.has(edge.to)) continue;
    adjacency.get(edge.from)!.push(edge.to);
    reverse.get(edge.to)!.push(edge.from);
  }
  for (const node of nodes) {
    adjacency.get(node)!.sort();
    reverse.get(node)!.sort();
  }

  const visited = new Set<string>();
  const finishOrder: string[] = [];
  for (const start of [...nodes].sort()) {
    if (visited.has(start)) continue;
    const stack: Array<{ node: string; index: number }> = [{ node: start, index: 0 }];
    visited.add(start);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      const next = adjacency.get(frame.node)![frame.index];
      if (next === undefined) {
        finishOrder.push(frame.node);
        stack.pop();
        continue;
      }
      frame.index++;
      if (visited.has(next)) continue;
      visited.add(next);
      stack.push({ node: next, index: 0 });
    }
  }

  const components: string[][] = [];
  const assigned = new Set<string>();
  for (const start of finishOrder.reverse()) {
    if (assigned.has(start)) continue;
    const component: string[] = [];
    const stack = [start];
    assigned.add(start);
    while (stack.length > 0) {
      const node = stack.pop()!;
      component.push(node);
      for (const next of reverse.get(node)!) {
        if (assigned.has(next)) continue;
        assigned.add(next);
        stack.push(next);
      }
    }
    component.sort();
    components.push(component);
  }
  return components;
}

function findCyclePath(component: readonly string[], edges: readonly CycleEdge[]): string[] {
  const members = new Set(component);
  const adjacency = new Map<string, string[]>();
  for (const node of component) adjacency.set(node, []);
  for (const edge of edges) {
    if (members.has(edge.from) && members.has(edge.to)) {
      adjacency.get(edge.from)!.push(edge.to);
    }
  }
  for (const node of component) adjacency.get(node)!.sort();

  for (const start of component) {
    const queue: string[] = [];
    const parent = new Map<string, string>();
    for (const next of adjacency.get(start)!) {
      if (next === start) return [start, start];
      parent.set(next, start);
      queue.push(next);
    }
    for (let index = 0; index < queue.length; index++) {
      const node = queue[index];
      for (const next of adjacency.get(node)!) {
        if (next === start) {
          const path = [node];
          let cursor = node;
          while (cursor !== start) {
            cursor = parent.get(cursor)!;
            path.push(cursor);
          }
          path.reverse();
          return [...path, start];
        }
        if (parent.has(next)) continue;
        parent.set(next, node);
        queue.push(next);
      }
    }
  }
  return [component[0], component[0]];
}

function nodeLabel(
  key: string,
  bySlug: ReadonlyMap<string, LoadedChange>,
  byChangeKey: ReadonlyMap<string, ChangeSnapshotEntry>
): string {
  if (key.startsWith('change:')) {
    const id = key.slice('change:'.length);
    const change = byChangeKey.get(id);
    return change ? `Change ${change.slug}` : `Change ${id}`;
  }
  const rest = key.slice('task:'.length);
  const slash = rest.indexOf('/');
  const slug = rest.slice(0, slash);
  const taskId = rest.slice(slash + 1);
  const change = bySlug.get(slug);
  const handle = change?.tasksById.get(taskId)?.task.handle;
  return `${slug}/${handle ?? taskId}`;
}

function issuePath(change: LoadedChange): string {
  const relative = path.relative(change.entry.changeDir, change.sourcePath);
  return relative.startsWith('..') || path.isAbsolute(relative)
    ? path.basename(change.sourcePath)
    : FileSystemUtils.toPosixPath(relative);
}

function collectCrossIssues(
  change: LoadedChange,
  bySlug: ReadonlyMap<string, LoadedChange>,
  byId: ReadonlyMap<string, ChangeSnapshotEntry>,
  tasksById: ReadonlyMap<string, LoadedChange[]>,
  cycleIssues: readonly CycleIssue[]
): OrgTaskCrossChangeIssue[] {
  if (!change.doc) return [];
  const issues: OrgTaskCrossChangeIssue[] = [];
  for (const structure of change.doc.tasks) {
    for (const declaration of structure.task.dependencies) {
      const lookup = lookupDeclaration(change, declaration, bySlug, byId, tasksById);
      if (lookup.kind === 'local' || lookup.kind === 'task' || lookup.kind === 'change') {
        continue;
      }
      issues.push({
        level: 'ERROR',
        path: issuePath(change),
        line: structure.task.line,
        message: `${lookup.kind === 'ambiguous' ? 'Ambiguous' : 'Dangling'} cross-Change dependency '${declaration}': ${lookup.detail}`,
      });
    }
  }
  for (const cycle of cycleIssues) {
    const hasCycleTask = change.doc.tasks.some(({ task }) =>
      cycle.taskKeys.has(taskKey(change.entry.slug, task.id))
    );
    const hasCycleChange = cycle.changeKeys.has(changeKey(change.entry.id));
    if (!hasCycleTask && !hasCycleChange) continue;
    const firstTask = change.doc.tasks.find(({ task }) =>
      cycle.taskKeys.has(taskKey(change.entry.slug, task.id))
    );
    issues.push({
      level: 'ERROR',
      path: issuePath(change),
      line: firstTask?.task.line ?? 1,
      message: cycle.message,
    });
  }
  return issues;
}

export async function loadOrgTaskCrossChangeProject(
  root: ResolvedOpenSpecRoot
): Promise<OrgTaskCrossChangeProject> {
  const [liveNames, archivedNames] = await Promise.all([
    listLiveChanges(root.changesDir),
    listArchiveEntries(root.archiveDir),
  ]);
  const inputs = [
    ...liveNames.map((name) => ({
      changeDir: path.join(root.changesDir, name),
      status: readChangeLifecycleMetadata(path.join(root.changesDir, name)),
    })),
    ...archivedNames.map((name) => ({
      changeDir: path.join(root.archiveDir, name),
      status: readChangeLifecycleMetadata(path.join(root.archiveDir, name)),
    })),
  ];
  const snapshot = buildChangeSnapshot(inputs);

  const changes: LoadedChange[] = [];
  for (const { changeDir, status } of inputs) {
    if (status.kind !== 'valid') continue;
    const entry = snapshot.byId.get(canonicalId(status.metadata.id));
    if (!entry || snapshot.conflictedIds.has(canonicalId(entry.id))) continue;
    let sourcePath: string;
    try {
      if (resolveSchemaArtifactFormat(status.metadata.schema, root.path) !== 'org') continue;
      sourcePath = sourcePathFor(changeDir, root.path);
    } catch {
      continue;
    }
    let doc: OrgTasksDocument | undefined;
    try {
      doc = parseOrgTasksDocument(await fs.readFile(sourcePath, 'utf-8'), sourcePath, {
        expectedTaskModel: status.metadata.task_model ?? DEFAULT_CHANGE_TASK_MODEL,
      });
    } catch (error) {
      if (!isNodeErrorCode(error, 'ENOENT')) {
        doc = undefined;
      }
    }
    changes.push({
      entry,
      sourcePath,
      ...(doc ? { doc } : {}),
      tasksById: new Map(doc?.tasks.map((entry) => [entry.task.id, entry]) ?? []),
      tasksByHandle: new Map(
        doc?.tasks.flatMap((entry) =>
          entry.task.handle ? [[entry.task.handle, entry] as const] : []
        ) ?? []
      ),
      orgTasksById: new Map(doc?.tasks.map(({ task }) => [task.id, task]) ?? []),
      orgTasksByHandle: new Map(
        doc?.tasks.flatMap(({ task }) =>
          task.handle ? [[task.handle, task] as const] : []
        ) ?? []
      ),
    });
  }

  const bySlug = new Map(changes.map((change) => [change.entry.slug, change]));
  const byId = new Map<string, ChangeSnapshotEntry>();
  for (const change of changes) byId.set(canonicalId(change.entry.id), change.entry);
  const tasksById = new Map<string, LoadedChange[]>();
  for (const change of changes) {
    for (const { task } of change.doc?.tasks ?? []) {
      const id = canonicalId(task.id);
      const matches = tasksById.get(id) ?? [];
      matches.push(change);
      tasksById.set(id, matches);
    }
  }

  const optimisticExecutions = new Map<string, OrgTaskExecutionGraph>();
  for (const change of changes) {
    if (!change.doc) continue;
    optimisticExecutions.set(
      change.entry.slug,
      evaluateOrgTaskExecution(change.doc, {
        externalDependencies: satisfyingExternalResolver(change, bySlug, byId, tasksById),
      })
    );
  }

  const taskNodes: string[] = [];
  const changeNodes: string[] = [];
  const edges: CycleEdge[] = [];
  for (const change of changes) {
    changeNodes.push(changeKey(change.entry.id));
    for (const structure of change.doc?.tasks ?? []) {
      taskNodes.push(taskKey(change.entry.slug, structure.task.id));
      edges.push(...dependencyEdgesForTask(change, structure, bySlug, byId, tasksById));
    }
    const leaves = change.doc?.tasks.filter(({ task }) => {
      const execution = optimisticExecutions.get(change.entry.slug);
      return execution?.byId.get(task.id)?.role === 'leaf';
    }) ?? [];
    for (const { task } of leaves) {
      edges.push({
        from: changeKey(change.entry.id),
        to: taskKey(change.entry.slug, task.id),
        crossChange: false,
      });
    }
    for (const dependencyId of change.entry.metadata.depends_on ?? []) {
      const target = byId.get(canonicalId(dependencyId));
      if (target) {
        edges.push({
          from: changeKey(change.entry.id),
          to: changeKey(target.id),
          crossChange: false,
        });
      }
    }
  }

  const nodes = [...taskNodes, ...changeNodes];
  const components = stronglyConnectedComponents(nodes, edges);
  const changeByKey = new Map(
    changes.map((change) => [changeKey(change.entry.id), change.entry])
  );
  const cycleIssues: CycleIssue[] = [];
  const cycleTaskKeys = new Set<string>();
  const cycleChangeKeys = new Set<string>();
  for (const component of components) {
    if (component.length === 1) {
      const node = component[0];
      const selfEdge = edges.some((edge) => edge.from === node && edge.to === node);
      if (!selfEdge) continue;
    }
    const componentEdges = edges.filter(
      (edge) => component.includes(edge.from) && component.includes(edge.to)
    );
    if (!componentEdges.some((edge) => edge.crossChange)) continue;
    const path = findCyclePath(component, componentEdges);
    const taskKeys = new Set(component.filter((node) => node.startsWith('task:')));
    const changeKeys = new Set(component.filter((node) => node.startsWith('change:')));
    for (const key of taskKeys) cycleTaskKeys.add(key);
    for (const key of changeKeys) cycleChangeKeys.add(key);
    cycleIssues.push({
      message: `Cross-Change dependency cycle: ${path
        .map((node) => nodeLabel(node, bySlug, changeByKey))
        .join(' -> ')}`,
      taskKeys,
      changeKeys,
    });
  }

  const actualExecutions = new Map<string, OrgTaskExecutionGraph>();
  const closedCache = new Map<string, boolean>();
  const actualResolverFor = (change: LoadedChange): OrgTaskExternalDependencyResolver => {
    const resolveTarget = (
      lookup: DeclarationLookup,
      stack: readonly string[]
    ): { satisfied: boolean; reason: 'not_delivered' | 'unknown' | 'cycle' } => {
      if (lookup.kind === 'unknown' || lookup.kind === 'ambiguous') {
        return { satisfied: false, reason: 'unknown' };
      }
      if (lookup.kind === 'change') {
        const key = changeKey(lookup.change.id);
        if (cycleChangeKeys.has(key)) return { satisfied: false, reason: 'cycle' };
        return lookup.change.state === 'completed'
          ? { satisfied: true, reason: 'not_delivered' }
          : { satisfied: false, reason: 'not_delivered' };
      }
      if (lookup.kind !== 'task') {
        return { satisfied: false, reason: 'unknown' };
      }
      const closed = isTaskClosed(lookup, stack);
      return closed
        ? { satisfied: true, reason: 'not_delivered' }
        : {
            satisfied: false,
            reason: cycleTaskKeys.has(
              taskKey(lookup.change.entry.slug, lookup.task.task.id)
            )
              ? 'cycle'
              : 'not_delivered',
          };
    };
    const isTaskClosed = (lookup: Extract<DeclarationLookup, { kind: 'task' }>, stack: readonly string[]): boolean => {
      const key = taskKey(lookup.change.entry.slug, lookup.task.task.id);
      if (lookup.change.entry.state === 'completed') return true;
      const cached = closedCache.get(key);
      if (cached !== undefined) return cached;
      if (stack.includes(key)) return false;
      const node = optimisticExecutions.get(lookup.change.entry.slug)?.byId.get(lookup.task.task.id);
      if (!node?.delivery.closed) {
        closedCache.set(key, false);
        return false;
      }
      const externalTargets = effectiveExternalReferences(
        lookup.change,
        lookup.task,
        bySlug,
        byId,
        tasksById
      );
      const closed = externalTargets.every((entry) =>
        resolveTarget(entry, [...stack, key]).satisfied
      );
      closedCache.set(key, closed);
      return closed;
    };

    return (_sourceTaskId, declaration): OrgTaskExternalDependencyResolution | undefined => {
      const lookup = lookupDeclaration(change, declaration, bySlug, byId, tasksById);
      if (lookup.kind === 'local') return undefined;
      const status = resolveTarget(lookup, []);
      return {
        dependencyId: lookup.dependencyId,
        satisfied: status.satisfied,
        reason: status.reason,
      };
    };
  };

  for (const change of changes) {
    if (!change.doc) continue;
    actualExecutions.set(
      change.entry.slug,
      evaluateOrgTaskExecution(change.doc, {
        externalDependencies: actualResolverFor(change),
      })
    );
  }

  const issuesByDir = new Map<string, OrgTaskCrossChangeIssue[]>();
  for (const change of changes) {
    issuesByDir.set(
      change.entry.changeDir,
      collectCrossIssues(change, bySlug, byId, tasksById, cycleIssues)
    );
  }

  return {
    root,
    changes,
    bySlug,
    byId,
    issuesFor: (changeDir) => issuesByDir.get(changeDir) ?? [],
    resolverFor: (changeSlug) => {
      const change = bySlug.get(changeSlug);
      return change?.doc ? actualResolverFor(change) : undefined;
    },
    executionFor: (changeSlug) => actualExecutions.get(changeSlug),
    docFor: (changeSlug) => bySlug.get(changeSlug)?.doc,
    targetFor: (changeSlug, declaration) => {
      const change = bySlug.get(changeSlug);
      if (!change) return undefined;
      const lookup = lookupDeclaration(change, declaration, bySlug, byId, tasksById);
      if (lookup.kind === 'local') return undefined;
      const resolver = actualResolverFor(change);
      const resolution = resolver(change.doc?.tasks[0]?.task.id ?? '', declaration);
      if (resolution === undefined) return undefined;
      if (lookup.kind === 'task') {
        return {
          dependencyId: resolution.dependencyId,
          kind: 'task',
          changeSlug: lookup.change.entry.slug,
          changeId: lookup.change.entry.id,
          taskId: lookup.task.task.id,
          ...(lookup.task.task.handle ? { taskHandle: lookup.task.task.handle } : {}),
          taskTitle: lookup.task.task.title,
          taskState: lookup.task.task.state,
          changeState: lookup.change.entry.state,
          satisfied: resolution.satisfied,
          reason: resolution.reason,
        };
      }
      if (lookup.kind === 'change') {
        return {
          dependencyId: resolution.dependencyId,
          kind: 'change',
          changeSlug: lookup.change.slug,
          changeId: lookup.change.id,
          changeState: lookup.change.state,
          satisfied: resolution.satisfied,
          reason: resolution.reason,
        };
      }
      return {
        dependencyId: resolution.dependencyId,
        kind: 'unknown',
        satisfied: false,
        reason: 'unknown',
      };
    },
  };
}
