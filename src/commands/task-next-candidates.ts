import { projectOrgTaskGraph, selectRunnableOrgTasks } from '../core/org-task-graph.js';
import { requireOrgTaskHandle } from '../core/org-task-identity.js';
import {
  assertDispatchPriorities,
  compareOrgTaskPriorityOrder,
  type OrgTaskPriority,
} from '../core/parsers/org-task-priority.js';
import { normalizeOrgTaskDispatchPath } from '../core/org-task-dispatch.js';
import type { OrgTasksDocument } from '../core/parsers/org-tasks.js';
import type { OrgTaskExecutionGraph } from '../core/org-task-execution.js';

export interface TaskNextFileClaim {
  change: string;
  task: string;
  files?: readonly string[];
}

export interface TaskNextTaskReference {
  change: string;
  task: string;
}

export interface TaskNextFileOverlapWarning {
  code: 'files_overlap';
  files: string[];
  tasks: [TaskNextTaskReference, TaskNextTaskReference];
}

function taskReferenceKey(reference: TaskNextTaskReference): string {
  return `${reference.change}\u0000${reference.task}`;
}

function positiveFileClaims(
  files: readonly string[] | undefined,
  platform: NodeJS.Platform
): Map<string, string> {
  const claims = new Map<string, string>();
  for (const declared of files ?? []) {
    let bangs = 0;
    while (bangs < declared.length && declared[bangs] === '!') bangs += 1;
    if (bangs % 2 === 1) continue;
    const normalized = normalizeOrgTaskDispatchPath(declared.slice(bangs).trim());
    if (!normalized.ok) continue;
    const key =
      platform === 'win32' || platform === 'darwin'
        ? normalized.path.toLowerCase()
        : normalized.path;
    if (!claims.has(key)) claims.set(key, normalized.path);
  }
  return claims;
}

export function findTaskNextFileOverlapWarnings(
  claims: readonly TaskNextFileClaim[],
  platform: NodeJS.Platform = process.platform
): TaskNextFileOverlapWarning[] {
  const ownersByFile = new Map<
    string,
    Array<{ displayPath: string; reference: TaskNextTaskReference }>
  >();
  for (const claim of claims) {
    const reference = { change: claim.change, task: claim.task };
    for (const [key, displayPath] of positiveFileClaims(claim.files, platform)) {
      const owners = ownersByFile.get(key);
      const entry = { displayPath, reference };
      if (owners) owners.push(entry);
      else ownersByFile.set(key, [entry]);
    }
  }

  const overlapByPair = new Map<
    string,
    { tasks: [TaskNextTaskReference, TaskNextTaskReference]; files: Set<string> }
  >();
  for (const owners of ownersByFile.values()) {
    for (let left = 0; left < owners.length; left += 1) {
      for (let right = left + 1; right < owners.length; right += 1) {
        const first = owners[left];
        const second = owners[right];
        const leftKey = taskReferenceKey(first.reference);
        const rightKey = taskReferenceKey(second.reference);
        if (leftKey === rightKey) continue;
        const [firstReference, secondReference] =
          leftKey < rightKey
            ? [first.reference, second.reference]
            : [second.reference, first.reference];
        const pairKey = `${taskReferenceKey(firstReference)}\u0000${taskReferenceKey(secondReference)}`;
        const existing = overlapByPair.get(pairKey);
        if (existing) existing.files.add(first.displayPath);
        else {
          overlapByPair.set(pairKey, {
            tasks: [firstReference, secondReference],
            files: new Set([first.displayPath]),
          });
        }
      }
    }
  }

  return [...overlapByPair.values()]
    .map(({ tasks, files }) => ({
      code: 'files_overlap' as const,
      files: [...files].sort(),
      tasks,
    }))
    .sort((left, right) => {
      const leftKey = left.tasks.map(taskReferenceKey).join('\u0000');
      const rightKey = right.tasks.map(taskReferenceKey).join('\u0000');
      return leftKey.localeCompare(rightKey);
    });
}

export function selectTaskNextCandidates(
  doc: OrgTasksDocument,
  visibleTaskIds: ReadonlySet<string>,
  execution?: OrgTaskExecutionGraph
): Array<{ task: string; title: string; priority?: OrgTaskPriority }> {
  assertDispatchPriorities(doc);
  const tasks = new Map(doc.tasks.map(({ task }) => [task.id, task]));
  const graph = execution
    ? projectOrgTaskGraph(doc, { execution })
    : projectOrgTaskGraph(doc);
  return selectRunnableOrgTasks(graph)
    .startable
    .filter(({ orgId }) => visibleTaskIds.has(orgId))
    .map(({ orgId, position }) => {
      const task = tasks.get(orgId);
      if (!task) throw new Error(`Task '${orgId}' is missing from ${doc.sourcePath}.`);
      return { task, position };
    })
    .sort((left, right) =>
      compareOrgTaskPriorityOrder(
        { priority: left.task.priority, position: left.position, orgId: left.task.id },
        { priority: right.task.priority, position: right.position, orgId: right.task.id }
      )
    )
    .map(({ task }) => ({
      task: requireOrgTaskHandle(task, doc.sourcePath),
      title: task.title,
      ...(task.priority !== undefined ? { priority: task.priority as OrgTaskPriority } : {}),
    }));
}
