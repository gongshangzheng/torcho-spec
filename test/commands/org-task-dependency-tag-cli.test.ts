import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';

const WARM_ID = '11111111-1111-4111-8111-111111111101';
const PREP_ID = '11111111-1111-4111-8111-111111111102';
const TRAIN_ID = '11111111-1111-4111-8111-111111111103';
const EVAL_ID = '11111111-1111-4111-8111-111111111104';

describe('task dependency and tag CLI commands', () => {
  let root: string;
  let changeDir: string;
  let tasksPath: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-dep-tag-cli-'));
    changeDir = path.join(root, 'tspec', 'changes', 'dep-tag-demo');
    tasksPath = path.join(changeDir, 'tasks.org');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n', 'utf8');
    const criteria = '- Training passed';
    const sha = computeCriteriaSha256(criteria);
    await fs.writeFile(
      tasksPath,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        '* TODO Prepare GPU',
        ':PROPERTIES:',
        `:ID: ${PREP_ID}`,
        ':HANDLE: prepare-gpu',
        ':END:',
        '* DONE Warm up GPU :gpu:',
        ':PROPERTIES:',
        `:ID: ${WARM_ID}`,
        ':HANDLE: warm-up',
        ':END:',
        '** Criteria',
        criteria,
        '** Evidences',
        '*** [PASS] 2026-12-20T00:00:00.000Z Verified',
        ':PROPERTIES:',
        ':ID: 88888888-8888-4888-8888-888888888801',
        ':SLUG: rec-1',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${sha}`,
        ':RECORDED_AT: 2026-12-20T00:00:00.000Z',
        ':END:',
        'Passed.',
        '* DONE Train model :ml:',
        ':PROPERTIES:',
        `:ID: ${TRAIN_ID}`,
        ':HANDLE: train-model',
        ':DEPENDS_ON: tag:gpu',
        ':END:',
        '** Criteria',
        criteria,
        '** Evidences',
        '*** [PASS] 2026-12-20T00:00:00.000Z Verified',
        ':PROPERTIES:',
        ':ID: 88888888-8888-4888-8888-888888888802',
        ':SLUG: rec-2',
        ':RESULT: pass',
        `:CRITERIA_SHA256: ${sha}`,
        ':RECORDED_AT: 2026-12-20T00:00:00.000Z',
        ':END:',
        'Passed.',
        '* TODO Evaluate model',
        ':PROPERTIES:',
        `:ID: ${EVAL_ID}`,
        ':HANDLE: evaluate',
        ':END:',
        '',
      ].join('\n'),
      'utf8'
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('manages direct and tag dependencies independently and supports create --tags', async () => {
    const created = await runCLI(
      [
        'task',
        'create',
        '--id',
        '5',
        '--title',
        'Benchmark GPU',
        '--criteria',
        '- Benchmark runs',
        '--tags',
        'gpu,bench',
        '--depends-on',
        `id:${WARM_ID}`,
        '--change',
        'dep-tag-demo',
        '--preview',
        '--json',
      ],
      { cwd: root }
    );
    expect(created.exitCode, created.stderr).toBe(0);
    const createdJson = JSON.parse(created.stdout) as { diff: string };
    expect(createdJson.diff).toContain(':gpu:bench:');

    const add = await runCLI(
      [
        'task',
        'dependency',
        'add',
        `id:${EVAL_ID}`,
        `id:${TRAIN_ID}`,
        'tag:gpu',
        '--change',
        'dep-tag-demo',
        '--json',
      ],
      { cwd: root }
    );
    expect(add.exitCode, add.stderr).toBe(0);

    const removeDirect = await runCLI(
      [
        'task',
        'dependency',
        'remove',
        `id:${EVAL_ID}`,
        `task:train-model`,
        '--change',
        'dep-tag-demo',
        '--json',
      ],
      { cwd: root }
    );
    expect(removeDirect.exitCode, removeDirect.stderr).toBe(0);

    const listed = await runCLI(
      ['task', 'dependency', 'list', `id:${EVAL_ID}`, '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(listed.exitCode, listed.stderr).toBe(0);
    const listPayload = JSON.parse(listed.stdout) as {
      dependencies: Array<{ declaration: string; type: string; memberCount: number; satisfiedCount: number }>;
    };
    expect(listPayload.dependencies).toEqual([
      {
        declaration: 'tag:gpu',
        type: 'tag',
        tagSlug: 'gpu',
        memberCount: 1,
        satisfiedCount: 1,
      },
    ]);
  });

  it('requires explicit set replacement or --clear and rejects invalid batches with zero write', async () => {
    const before = await fs.readFile(tasksPath, 'utf8');

    const emptySet = await runCLI(
      ['task', 'dependency', 'set', `id:${EVAL_ID}`, '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(emptySet.exitCode).toBe(1);
    expect(await fs.readFile(tasksPath, 'utf8')).toBe(before);

    const conflictSet = await runCLI(
      ['task', 'tag', 'set', `id:${PREP_ID}`, 'gpu', '--clear', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(conflictSet.exitCode).toBe(1);
    expect(await fs.readFile(tasksPath, 'utf8')).toBe(before);

    const invalidBatch = await runCLI(
      ['task', 'tag', 'add', `id:${PREP_ID}`, 'valid-tag', 'bad tag!', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(invalidBatch.exitCode).toBe(1);
    expect(await fs.readFile(tasksPath, 'utf8')).toBe(before);

    const replaced = await runCLI(
      ['task', 'dependency', 'set', `id:${EVAL_ID}`, `id:${WARM_ID}`, `id:${TRAIN_ID}`, '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(replaced.exitCode, replaced.stderr).toBe(0);

    const cleared = await runCLI(
      ['task', 'dependency', 'set', `id:${EVAL_ID}`, '--clear', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(cleared.exitCode, cleared.stderr).toBe(0);

    const listed = await runCLI(
      ['task', 'dependency', 'list', `id:${EVAL_ID}`, '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(listed.exitCode, listed.stderr).toBe(0);
    expect(JSON.parse(listed.stdout).dependencies).toEqual([]);
  });

  it('aligns tag list, tree --tag, dependency --expand, dependency --reverse, and conflict/force semantics', async () => {
    const tagsRes = await runCLI(
      ['task', 'tag', 'list', `id:${TRAIN_ID}`, '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(tagsRes.exitCode, tagsRes.stderr).toBe(0);
    expect(JSON.parse(tagsRes.stdout).tags).toEqual(['ml']);

    const treeRes = await runCLI(
      ['task', 'tree', '--tag', 'gpu', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(treeRes.exitCode, treeRes.stderr).toBe(0);
    const treeText = treeRes.stdout;
    expect(treeText).toContain(WARM_ID);
    expect(treeText).not.toContain(TRAIN_ID);
    expect(treeText).not.toContain(PREP_ID);

    const addDirect = await runCLI(
      ['task', 'dependency', 'add', `id:${EVAL_ID}`, `id:${WARM_ID}`, 'tag:gpu', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(addDirect.exitCode, addDirect.stderr).toBe(0);

    const expanded = await runCLI(
      ['task', 'dependency', 'list', `id:${EVAL_ID}`, '--expand', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(expanded.exitCode, expanded.stderr).toBe(0);
    const expandedDeps = JSON.parse(expanded.stdout).dependencies as Array<{
      declaration: string;
      members: Array<{ id: string; delivered: boolean }>;
    }>;
    expect(expandedDeps.find((d) => d.declaration === 'tag:gpu')?.members.map((m) => m.id)).toEqual([WARM_ID]);

    const reverse = await runCLI(
      ['task', 'dependency', 'list', `id:${WARM_ID}`, '--reverse', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(reverse.exitCode, reverse.stderr).toBe(0);
    const dependents = JSON.parse(reverse.stdout).dependents as Array<{
      sourceTaskId: string;
      type: string;
      declaration: string;
    }>;
    expect(dependents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceTaskId: EVAL_ID, type: 'direct' }),
        expect.objectContaining({ sourceTaskId: EVAL_ID, type: 'tag', declaration: 'tag:gpu' }),
        expect.objectContaining({ sourceTaskId: TRAIN_ID, type: 'tag', declaration: 'tag:gpu' }),
      ])
    );

    const conflictTag = await runCLI(
      ['task', 'tag', 'add', `id:${PREP_ID}`, 'gpu', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(conflictTag.exitCode).toBe(1);
    expect(conflictTag.stdout).toContain('execution_conflict');

    const forcedTag = await runCLI(
      ['task', 'tag', 'add', `id:${PREP_ID}`, 'gpu', '--force', '--change', 'dep-tag-demo', '--json'],
      { cwd: root }
    );
    expect(forcedTag.exitCode, forcedTag.stderr).toBe(0);
    expect(JSON.parse(forcedTag.stdout).details.forced).toBe(true);
  });
});
