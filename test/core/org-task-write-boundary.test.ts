import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import {
  OrgTaskEditError,
  applyOrgTaskMutation,
  planOrgTaskMutation,
  type OrgTaskExecutionConflict,
} from '../../src/core/org-task-editor.js';
import { evaluateOrgTaskExecution } from '../../src/core/org-task-execution.js';
import { projectOrgTaskGraph, selectRunnableOrgTasks } from '../../src/core/org-task-graph.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { readOrgTasksReadiness } from '../../src/utils/task-progress.js';

function doneEvidenceBlock(stars: string, idSuffix: string, criteria: string): string[] {
  const sha = computeCriteriaSha256(criteria);
  return [
    `${stars} Criteria`,
    criteria,
    `${stars} Evidences`,
    `${stars}* [PASS] 2026-12-20T00:00:00.000Z Verified`,
    ':PROPERTIES:',
    `:ID: 88888888-8888-4888-8888-8888888888${idSuffix}`,
    `:SLUG: rec-${idSuffix}`,
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    ':RECORDED_AT: 2026-12-20T00:00:00.000Z',
    ':END:',
    'Independent checks passed.',
  ];
}

function buildScenarioTasks(options?: {
  prepareTagged?: boolean;
  includeUnrelatedBlocked?: boolean;
}): string {
  const lines = [
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '',
    `* TODO Prepare GPU${options?.prepareTagged ? ' :gpu:' : ''}`,
    ':PROPERTIES:',
    ':ID: 11111111-1111-4111-8111-111111111101',
    ':HANDLE: prepare-gpu',
    ':END:',
    '* DONE Warm up GPU :gpu:',
    ':PROPERTIES:',
    ':ID: 11111111-1111-4111-8111-111111111100',
    ':HANDLE: warm-up',
    ':END:',
    ...doneEvidenceBlock('**', '00', '- GPU warm-up passed'),
    '* DONE Train model',
    ':PROPERTIES:',
    ':ID: 11111111-1111-4111-8111-111111111102',
    ':HANDLE: train-model',
    ':DEPENDS_ON: tag:gpu',
    ':END:',
    ...doneEvidenceBlock('**', '02', '- Model training metrics passed'),
    '* DOING Evaluate model',
    ':PROPERTIES:',
    ':ID: 11111111-1111-4111-8111-111111111103',
    ':HANDLE: evaluate',
    ':DEPENDS_ON: id:11111111-1111-4111-8111-111111111102',
    ':END:',
    '** Criteria',
    '- Evaluation completed',
  ];
  if (options?.includeUnrelatedBlocked) {
    lines.push(
      '* TODO Unrelated missing blocker',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111104',
      ':HANDLE: unrelated-blocker',
      ':END:',
      '* DOING Unrelated blocked task',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111105',
      ':HANDLE: unrelated-blocked',
      ':DEPENDS_ON: id:11111111-1111-4111-8111-111111111104',
      ':END:'
    );
  }
  lines.push('');
  return lines.join('\n');
}

describe('org-task-editor write entry boundary and force semantics', () => {
  let cwd: string;
  let changeDir: string;
  let tasksPath: string;
  let otherChangeDir: string;
  let otherTaskId: string;

  beforeEach(async () => {
    cwd = realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-write-boundary-')));
    changeDir = path.join(cwd, 'tspec', 'changes', 'boundary-change');
    otherChangeDir = path.join(cwd, 'tspec', 'changes', 'other-change');
    tasksPath = path.join(changeDir, 'tasks.org');
    otherTaskId = '99999999-9999-4999-8999-999999999901';
    await fs.mkdir(changeDir, { recursive: true });
    await fs.mkdir(otherChangeDir, { recursive: true });
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n', 'utf8');
    await fs.writeFile(path.join(otherChangeDir, '.tspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n', 'utf8');
    await fs.writeFile(
      path.join(otherChangeDir, 'tasks.org'),
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '* TODO External task',
        ':PROPERTIES:',
        `:ID: ${otherTaskId}`,
        ':HANDLE: external-secret',
        ':END:',
        '',
      ].join('\n'),
      'utf8'
    );
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('rejects illegal references, cycles, unauthorized writes, and stale preview hashes with zero writes even under force', async () => {
    const initial = buildScenarioTasks();
    await fs.writeFile(tasksPath, initial, 'utf8');
    const initialBytes = await fs.readFile(tasksPath);

    await expect(
      applyOrgTaskMutation(tasksPath, {
        type: 'edit',
        taskId: `id:${otherTaskId}`,
        title: 'Cross change target',
        force: true,
      })
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(OrgTaskEditError);
      expect((error as OrgTaskEditError).diagnostic.code).toBe('task_not_found');
      expect((error as OrgTaskEditError).message).not.toContain('external-secret');
      return true;
    });

    await expect(
      applyOrgTaskMutation(tasksPath, {
        type: 'edit',
        taskId: 'id:11111111-1111-4111-8111-111111111101',
        dependsOn: ['id:missing-task'],
        force: true,
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'task_not_found' } });

    await expect(
      applyOrgTaskMutation(tasksPath, {
        type: 'edit',
        taskId: 'id:11111111-1111-4111-8111-111111111101',
        dependsOn: ['id:11111111-1111-4111-8111-111111111101'],
        force: true,
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'dependency_cycle' } });

    const duplicateContent = `${initial}* TODO Duplicate ID\n:PROPERTIES:\n:ID: 11111111-1111-4111-8111-111111111101\n:END:\n`;
    await expect(
      applyOrgTaskMutation(tasksPath, {
        type: 'edit',
        taskId: 'id:11111111-1111-4111-8111-111111111101',
        title: 'Still invalid',
        force: true,
      }, {
        authorize: () => {
          throw new OrgTaskEditError('Unauthorized write', 'unauthorized_write');
        },
      })
    ).rejects.toMatchObject({ diagnostic: { code: 'unauthorized_write' } });
    expect(duplicateContent).toContain('11111111-1111-4111-8111-111111111101');

    const preview = planOrgTaskMutation(initial, tasksPath, {
      type: 'split',
      taskId: 'id:11111111-1111-4111-8111-111111111101',
      mode: 'children',
      parts: [
        { id: 'part-a', title: 'Part A', criteria: '- A passes' },
        { id: 'part-b', title: 'Part B', criteria: '- B passes' },
      ],
    });
    const updated = initial.replace('Prepare GPU', 'Prepare GPU v2');
    await fs.writeFile(tasksPath, updated, 'utf8');
    const updatedBytes = await fs.readFile(tasksPath);
    await expect(
      applyOrgTaskMutation(
        tasksPath,
        {
          type: 'split',
          taskId: 'id:11111111-1111-4111-8111-111111111101',
          mode: 'children',
          parts: [
            { id: 'part-a', title: 'Part A', criteria: '- A passes' },
            { id: 'part-b', title: 'Part B', criteria: '- B passes' },
          ],
          force: true,
        },
        { previewHash: preview.previewHash }
      )
    ).rejects.toMatchObject({ diagnostic: { code: 'preview_hash_mismatch' } });
    expect(await fs.readFile(tasksPath)).toEqual(updatedBytes);

    await fs.writeFile(tasksPath, initialBytes);
    await fs.writeFile(tasksPath, duplicateContent, 'utf8');
    const duplicateBytes = await fs.readFile(tasksPath);
    await expect(
      applyOrgTaskMutation(tasksPath, {
        type: 'edit',
        taskId: 'id:11111111-1111-4111-8111-111111111101',
        title: 'Edited duplicate',
        force: true,
      })
    ).rejects.toThrow();
    expect(await fs.readFile(tasksPath)).toEqual(duplicateBytes);

    const dirEntries = await fs.readdir(changeDir);
    expect(dirEntries.filter((entry) => entry.endsWith('.tmp'))).toEqual([]);
  });

  it('rejects new execution conflicts by default with direct and indirect impacts, and allows conflict-removing edits', async () => {
    const content = buildScenarioTasks({ includeUnrelatedBlocked: true });
    await fs.writeFile(tasksPath, content, 'utf8');
    const beforeBytes = await fs.readFile(tasksPath);

    const preview = planOrgTaskMutation(content, tasksPath, {
      type: 'edit',
      taskId: 'prepare-gpu',
      tags: ['gpu'],
    });
    const previewConflicts = preview.details.executionConflicts as OrgTaskExecutionConflict[];
    expect(previewConflicts).toEqual([
      expect.objectContaining({
        taskId: '11111111-1111-4111-8111-111111111102',
        handle: 'train-model',
        state: 'DONE',
        direct: true,
      }),
      expect.objectContaining({
        taskId: '11111111-1111-4111-8111-111111111103',
        handle: 'evaluate',
        state: 'DOING',
        direct: false,
      }),
    ]);

    await expect(
      applyOrgTaskMutation(tasksPath, {
        type: 'edit',
        taskId: 'prepare-gpu',
        tags: ['gpu'],
      })
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(OrgTaskEditError);
      const editError = error as OrgTaskEditError;
      expect(editError.diagnostic.code).toBe('execution_conflict');
      expect(editError.message).toContain('train-model');
      expect(editError.message).toContain('evaluate');
      expect(editError.message).toContain('direct');
      expect(editError.message).toContain('indirect');
      expect(editError.message).toContain('--force');
      expect(editError.diagnostic.fix).toContain('--force');
      return true;
    });
    expect(await fs.readFile(tasksPath)).toEqual(beforeBytes);

    const tagged = buildScenarioTasks({ prepareTagged: true, includeUnrelatedBlocked: true });
    await fs.writeFile(tasksPath, tagged, 'utf8');
    const resolved = await applyOrgTaskMutation(tasksPath, {
      type: 'edit',
      taskId: 'prepare-gpu',
      tags: [],
    });
    expect(resolved.applied).toBe(true);
    expect(resolved.details.executionConflicts).toBeUndefined();
    expect(resolved.nextContent).not.toContain('Prepare GPU :gpu:');

    const titleEditPreservesTags = await applyOrgTaskMutation(tasksPath, {
      type: 'edit',
      taskId: 'prepare-gpu',
      tags: ['gpu'],
      force: true,
    });
    expect(titleEditPreservesTags.applied).toBe(true);
    const renamed = await applyOrgTaskMutation(tasksPath, {
      type: 'edit',
      taskId: 'prepare-gpu',
      title: 'Prepare GPU drivers',
    });
    expect(renamed.applied).toBe(true);
    expect(renamed.nextContent).toContain('* TODO Prepare GPU drivers :gpu:');
  });

  it('commits forced conflict while preserving records and blocking delivery, runnable progression, and archive readiness', async () => {
    const content = buildScenarioTasks();
    await fs.writeFile(tasksPath, content, 'utf8');

    const observed: Array<{ snapshotHash: string; count: number }> = [];
    const result = await applyOrgTaskMutation(
      tasksPath,
      {
        type: 'edit',
        taskId: 'prepare-gpu',
        tags: ['gpu'],
        force: true,
      },
      {
        authorize: ({ snapshotHash, conflicts }) => {
          observed.push({ snapshotHash, count: conflicts.length });
        },
      }
    );

    expect(observed).toHaveLength(1);
    expect(observed[0]).toEqual({ snapshotHash: result.snapshotHash, count: 2 });
    expect(result.applied).toBe(true);
    expect(result.details.forced).toBe(true);
    expect((result.details.executionConflicts as OrgTaskExecutionConflict[]).map((c) => c.handle)).toEqual([
      'train-model',
      'evaluate',
    ]);
    expect(result.summary).toContain('forced');

    const afterContent = await fs.readFile(tasksPath, 'utf8');
    expect(afterContent).toContain('* TODO Prepare GPU :gpu:');
    expect(afterContent).toContain('* DONE Train model');
    expect(afterContent).toContain('Independent checks passed.');
    expect(afterContent).toContain('* DOING Evaluate model');

    const doc = parseOrgTasksDocument(afterContent, tasksPath);
    const execution = evaluateOrgTaskExecution(doc);
    const trainNode = execution.byId.get('11111111-1111-4111-8111-111111111102')!;
    const evalNode = execution.byId.get('11111111-1111-4111-8111-111111111103')!;

    const trainTask = doc.tasks.find(({ task }) => task.id === '11111111-1111-4111-8111-111111111102')!.task;
    const evalTask = doc.tasks.find(({ task }) => task.id === '11111111-1111-4111-8111-111111111103')!.task;

    expect(trainTask.state).toBe('DONE');
    expect(trainNode.entry.ready).toBe(false);
    expect(trainNode.delivery.delivered).toBe(false);
    expect(trainNode.delivery.reason).toBe('entry_blocked');
    expect(trainNode.entry.blockedBy.map((b) => b.dependencyId)).toEqual([
      '11111111-1111-4111-8111-111111111101',
    ]);

    expect(evalTask.state).toBe('DOING');
    expect(evalNode.entry.ready).toBe(false);
    expect(evalNode.entry.blockedBy.map((b) => b.dependencyId)).toEqual([
      '11111111-1111-4111-8111-111111111102',
    ]);

    const graph = projectOrgTaskGraph(doc, { sourcePath: 'tasks.org' });
    const runnable = selectRunnableOrgTasks(graph);
    expect(runnable.startable.map((task) => task.orgId)).toEqual([
      '11111111-1111-4111-8111-111111111101',
    ]);
    expect(runnable.blocked.map((task) => task.orgId)).toContain(
      '11111111-1111-4111-8111-111111111103'
    );

    const readiness = await readOrgTasksReadiness(changeDir, cwd, 'spec-driven-org');
    expect(readiness.missing).toBe(false);
    if (!readiness.missing) {
      expect(readiness.readiness.ready).toBe(false);
      expect(readiness.readiness.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'unsatisfied_dependency',
            taskId: '11111111-1111-4111-8111-111111111102',
            dependencies: ['11111111-1111-4111-8111-111111111101'],
          }),
          expect.objectContaining({
            code: 'unsatisfied_dependency',
            taskId: '11111111-1111-4111-8111-111111111103',
            dependencies: ['11111111-1111-4111-8111-111111111102'],
          }),
        ])
      );
    }
  });
});
