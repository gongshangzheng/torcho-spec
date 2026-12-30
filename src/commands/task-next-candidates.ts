import { projectOrgTaskGraph, selectRunnableOrgTasks } from '../core/org-task-graph.js';
import { requireOrgTaskHandle } from '../core/org-task-identity.js';
import {
  assertDispatchPriorities,
  compareOrgTaskPriorityOrder,
  type OrgTaskPriority,
} from '../core/parsers/org-task-priority.js';
import type { OrgTasksDocument } from '../core/parsers/org-tasks.js';
import type { OrgTaskExecutionGraph } from '../core/org-task-execution.js';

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
