import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

const HEADER = [
  '#+TITLE: In-Place Split Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY | DONE CANCELLED ABORTED',
  '',
].join('\n');

describe('org-task in-place split and acceptance leaf contract (ee5a148a)', () => {
  let rootDir: string;
  let tasksFile: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-in-place-split-'));
    const changeDir = path.join(rootDir, 'tspec', 'changes', 'split-demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000099',
        'slug: split-demo',
        'state: active',
        'created: 2026-12-27',
        '',
      ].join('\n'),
      'utf-8'
    );
    tasksFile = path.join(changeDir, 'tasks.org');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const run = (args: string[]) =>
    runCLI(['task', ...args, '--change', 'split-demo', '--json'], { cwd: rootDir });

  it('produces identical part order and group-local dependencies for --input and --input-file with spaces in path', async () => {
    const source = [
      HEADER,
      '* DONE Prepare :infra:',
      ':PROPERTIES:',
      ':ID: prepare-id',
      ':HANDLE: prepare',
      ':END:',
      '* TODO Train model :ml:gpu:',
      ':PROPERTIES:',
      ':ID: train-id',
      ':HANDLE: train-model',
      ':DEPENDS_ON: prepare-id',
      ':FILES: src/train.ts',
      ':RESOURCES: gpu-0',
      ':DRIVER: orca',
      ':PRIORITY: high',
      ':END:',
      'Train description prose.',
      '* TODO Evaluate',
      ':PROPERTIES:',
      ':ID: eval-id',
      ':HANDLE: evaluate',
      ':DEPENDS_ON: train-id',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, source, 'utf-8');

    const parts = [
      { slug: 'fetch-data', title: 'Fetch data', criteria: '- Data ready' },
      { slug: 'fit-weights', title: 'Fit weights', criteria: '- Weights saved', dependsOn: ['fetch-data'] },
    ];
    const spacedDir = path.join(rootDir, 'dir with spaces');
    await fs.mkdir(spacedDir, { recursive: true });
    const inputFile = path.join(spacedDir, 'split parts.json');
    await fs.writeFile(inputFile, JSON.stringify(parts), 'utf-8');

    const inlinePreview = await run(['split', 'id:train-id', '--input', JSON.stringify(parts), '--preview']);
    const filePreview = await run(['split', 'id:train-id', '--input-file', inputFile, '--preview']);
    expect(inlinePreview.exitCode, inlinePreview.stderr + inlinePreview.stdout).toBe(0);
    expect(filePreview.exitCode, filePreview.stderr + filePreview.stdout).toBe(0);
    const inlineJson = JSON.parse(inlinePreview.stdout);
    const fileJson = JSON.parse(filePreview.stdout);
    const normalizeDiff = (diff: string, ids: string[]) =>
      ids.reduce((text, id, idx) => text.replaceAll(id, `<CHILD_${idx}>`), diff);
    expect(
      normalizeDiff(fileJson.diff, fileJson.details.newTaskIds)
    ).toBe(
      normalizeDiff(inlineJson.diff, inlineJson.details.newTaskIds)
    );
    expect(inlineJson.details.parentTaskId).toBeUndefined();
    expect(inlineJson.details.acceptanceTaskId).toBeUndefined();

    const commitRes = await run(['split', 'id:train-id', '--input-file', inputFile, '--preview-hash', fileJson.previewHash]);
    expect(commitRes.exitCode, commitRes.stderr + commitRes.stdout).toBe(0);
    const [child1Id, child2Id] = fileJson.details.newTaskIds as [string, string];

    const updated = await fs.readFile(tasksFile, 'utf-8');
    expect(updated).not.toMatch(/:(?:FILES|RESOURCES|DRIVER|PRIORITY):/);
    const parentShow = JSON.parse((await run(['show', 'id:train-id', '--identity-ids', '--hierarchy', '--dispatch'])).stdout).task;
    expect(parentShow.description).toBe('Train description prose.');
    expect(parentShow.dependencyTasks).toEqual([{ id: 'prepare-id' }]);
    const parentTags = JSON.parse((await run(['tag', 'list', 'id:train-id'])).stdout).tags;
    expect(parentTags).toEqual(['ml', 'gpu']);
    const child1Tags = JSON.parse((await run(['tag', 'list', `id:${child1Id}`])).stdout).tags;
    expect(child1Tags).toEqual([]);
    const child2Deps = JSON.parse((await run(['dependency', 'list', `id:${child2Id}`])).stdout);
    expect(child2Deps.dependencies.map((d: { targetId: string }) => d.targetId)).toEqual([child1Id]);
    const evalShow = JSON.parse((await run(['show', 'id:eval-id', '--identity-ids', '--hierarchy'])).stdout).task;
    expect(evalShow.dependencyTasks).toEqual([{ id: 'train-id' }]);
  });

  it('protects acceptance leaf prerequisites against remove/set --clear/--force while allowing extra ordinary dependencies', async () => {
    const source = [
      HEADER,
      '* TODO Extra note',
      ':PROPERTIES:',
      ':ID: extra-id',
      ':HANDLE: extra-note',
      ':END:',
      '** Criteria',
      '- Note ready',
      '* TODO Feature',
      ':PROPERTIES:',
      ':ID: feature-id',
      ':HANDLE: feature',
      ':END:',
      '** Criteria',
      '*** Criterion One',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111101',
      ':SLUG: crit-one',
      ':VERIFIER: intelligence',
      ':END:',
      'First criterion body.',
      '*** Criterion Two',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111102',
      ':SLUG: crit-two',
      ':VERIFIER: intelligence',
      ':END:',
      'Second criterion body.',
      '** Evidences',
      '*** [PASS] 2026-12-27T00:00:00.000Z Prior pass',
      ':PROPERTIES:',
      ':ID: 22222222-2222-4222-8222-222222222201',
      ':SLUG: old-pass',
      ':RESULT: pass',
      ':CRITERIA_SHA256: none',
      ':RECORDED_AT: 2026-12-27T00:00:00.000Z',
      ':END:',
      'Old run output.',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, source, 'utf-8');

    const parts = JSON.stringify([
      { slug: 'work-a', title: 'Work A', criteria: '- A done' },
      { slug: 'work-b', title: 'Work B', criteria: '- B done' },
    ]);
    const previewRes = await run(['split', 'id:feature-id', '--input', parts, '--preview']);
    expect(previewRes.exitCode, previewRes.stderr + previewRes.stdout).toBe(0);
    const previewJson = JSON.parse(previewRes.stdout);
    const [workAId, workBId] = previewJson.details.newTaskIds as [string, string];
    const acceptId = previewJson.details.acceptanceTaskId as string;
    const commitRes = await run(['split', 'id:feature-id', '--input', parts, '--preview-hash', previewJson.previewHash]);
    expect(commitRes.exitCode, commitRes.stderr + commitRes.stdout).toBe(0);

    // Criterion IDs, slugs, verifiers, and bodies move intact; historical evidence stays on parent.
    const afterSplit = await fs.readFile(tasksFile, 'utf-8');
    expect(afterSplit).toContain(':ID: 11111111-1111-4111-8111-111111111101');
    expect(afterSplit).toContain(':SLUG: crit-one');
    expect(afterSplit).toContain(':ID: 11111111-1111-4111-8111-111111111102');
    expect(afterSplit).toContain(':SLUG: crit-two');
    expect(afterSplit).toContain(`:ACCEPTANCE_FOR: feature-id`);
    const acceptShow = JSON.parse((await run(['show', `id:${acceptId}`])).stdout).task;
    expect(acceptShow.state).toBe('TODO');
    expect(acceptShow.evidence).toBeUndefined();
    const parentShow = JSON.parse((await run(['show', 'id:feature-id', '--sections', 'evidence'])).stdout).task;
    expect(parentShow.evidence).toContain('Prior pass');

    // Add and remove an extra ordinary dependency on the acceptance leaf.
    const addExtra = await run(['dependency', 'add', `id:${acceptId}`, 'id:extra-id']);
    expect(addExtra.exitCode, addExtra.stderr + addExtra.stdout).toBe(0);
    const removeExtra = await run(['dependency', 'remove', `id:${acceptId}`, 'id:extra-id']);
    expect(removeExtra.exitCode, removeExtra.stderr + removeExtra.stdout).toBe(0);

    // Removing a required work child or calling set --clear rejects even with --force and leaves file unchanged.
    const beforeProtected = await fs.readFile(tasksFile, 'utf-8');
    for (const badCmd of [
      ['dependency', 'remove', `id:${acceptId}`, `id:${workAId}`, '--force'],
      ['dependency', 'set', `id:${acceptId}`, '--clear', '--force'],
      ['dependency', 'set', `id:${acceptId}`, `id:${workAId}`, '--force'],
    ]) {
      const res = await run(badCmd);
      expect(res.exitCode).toBe(1);
      expect(JSON.parse(res.stdout).status[0].code).toBe('acceptance_prerequisite_violation');
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(beforeProtected);
    }

    // Re-splitting work-a keeps the acceptance leaf waiting for the entire nested subtree.
    const subParts = JSON.stringify([
      { slug: 'work-a1', title: 'Work A1', criteria: '- A1 done' },
      { slug: 'work-a2', title: 'Work A2', criteria: '- A2 done' },
    ]);
    const subPreview = await run(['split', `id:${workAId}`, '--input', subParts, '--preview']);
    expect(subPreview.exitCode, subPreview.stderr + subPreview.stdout).toBe(0);
    const subPreviewJson = JSON.parse(subPreview.stdout);
    const [workA1Id, workA2Id] = subPreviewJson.details.newTaskIds as [string, string];
    const subAcceptId = subPreviewJson.details.acceptanceTaskId as string;
    const subCommit = await run(['split', `id:${workAId}`, '--input', subParts, '--preview-hash', subPreviewJson.previewHash]);
    expect(subCommit.exitCode, subCommit.stderr + subCommit.stdout).toBe(0);

    // Acceptance leaf stays blocked until work-a1, work-a2, sub-acceptance, and work-b are all DONE.
    for (const id of [workA1Id, workA2Id, subAcceptId]) {
      expect((await run(['start', `id:${id}`])).exitCode).toBe(0);
      expect((await run(['edit', `id:${id}`, '--driver', 'orca'])).exitCode).toBe(0);
      expect((await run(['submit', `id:${id}`])).exitCode).toBe(0);
      expect((await run(['accept', `id:${id}`, '--recorder', 'verifier-1'])).exitCode).toBe(0);
    }
    const stillBlocked = await run(['start', `id:${acceptId}`]);
    expect(stillBlocked.exitCode).toBe(1);
    expect(JSON.parse(stillBlocked.stdout).status[0].code).toBe('unsatisfied_dependency');

    expect((await run(['start', `id:${workBId}`])).exitCode).toBe(0);
    expect((await run(['edit', `id:${workBId}`, '--driver', 'orca'])).exitCode).toBe(0);
    expect((await run(['submit', `id:${workBId}`])).exitCode).toBe(0);
    expect((await run(['accept', `id:${workBId}`, '--recorder', 'verifier-1'])).exitCode).toBe(0);

    const acceptStart = await run(['start', `id:${acceptId}`]);
    expect(acceptStart.exitCode, acceptStart.stderr + acceptStart.stdout).toBe(0);
  }, 30_000);

  it('rejects splitting VERIFY, CANCELLED, ABORTED, and non-leaf targets without writing even under --force', async () => {
    const source = [
      HEADER,
      '* TODO Parent With Children',
      ':PROPERTIES:',
      ':ID: parent-id',
      ':HANDLE: parent-with-children',
      ':END:',
      '** TODO Child Leaf',
      ':PROPERTIES:',
      ':ID: child-id',
      ':HANDLE: child-leaf',
      ':END:',
      '* VERIFY Pending Acceptance',
      ':PROPERTIES:',
      ':ID: verify-id',
      ':HANDLE: verify-leaf',
      ':DRIVER: driver-1',
      ':END:',
      '* CANCELLED Stopped Task',
      ':PROPERTIES:',
      ':ID: cancelled-id',
      ':HANDLE: cancelled-leaf',
      ':END:',
      '* ABORTED Abandoned Task',
      ':PROPERTIES:',
      ':ID: aborted-id',
      ':HANDLE: aborted-leaf',
      ':END:',
      '',
    ].join('\n');
    await fs.writeFile(tasksFile, source, 'utf-8');
    const parts = JSON.stringify([
      { slug: 'a', title: 'Part A', criteria: '- A' },
      { slug: 'b', title: 'Part B', criteria: '- B' },
    ]);
    for (const target of ['id:parent-id', 'id:verify-id', 'id:cancelled-id', 'id:aborted-id']) {
      const rejected = await run(['split', target, '--input', parts, '--force', '--preview']);
      expect(rejected.exitCode, `${target}: ${rejected.stdout}${rejected.stderr}`).toBe(1);
      expect(JSON.parse(rejected.stdout).status[0].code).toBe('cannot_split_task');
      expect(await fs.readFile(tasksFile, 'utf-8')).toBe(source);
    }
  });
});
