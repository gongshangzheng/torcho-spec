import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

const HEADER = [
  '#+TITLE: Count Delta Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
].join('\n');

const CHANGE = 'delta-demo';
const ID_A = '22222222-2222-4222-8222-222222222201';
const ID_B = '22222222-2222-4222-8222-222222222202';
const ID_C = '22222222-2222-4222-8222-222222222203';

describe('write-command count deltas (entry-6)', () => {
  let rootDir: string;
  let changeDir: string;
  let tasksFile: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-count-deltas-'));
    changeDir = path.join(rootDir, 'tspec', 'changes', CHANGE);
    tasksFile = path.join(changeDir, 'tasks.org');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(rootDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 00000000-0000-4000-8000-000000000201',
        `slug: ${CHANGE}`,
        'state: active',
        'created: 2026-12-27',
        '',
      ].join('\n'),
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const writeTasks = (body: string) => fs.writeFile(tasksFile, `${HEADER}${body}\n`, 'utf-8');

  it('reports leafCount and startable deltas on task create (including from empty file) and omits on title-only edit', async () => {
    const firstPreview = await runCLI(
      [
        'task',
        'create',
        '--id',
        '1',
        '--title',
        'First task',
        '--criteria',
        '- Done',
        '--change',
        CHANGE,
        '--preview',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(firstPreview.exitCode, firstPreview.stderr + firstPreview.stdout).toBe(0);
    const firstPreviewJson = JSON.parse(firstPreview.stdout) as { previewHash: string };
    expect(firstPreviewJson).not.toHaveProperty('changes');

    const created = await runCLI(
      [
        'task',
        'create',
        '--id',
        '1',
        '--title',
        'First task',
        '--criteria',
        '- Done',
        '--change',
        CHANGE,
        '--preview-hash',
        firstPreviewJson.previewHash,
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(created.exitCode, created.stderr + created.stdout).toBe(0);
    const createdJson = JSON.parse(created.stdout) as {
      applied: boolean;
      details: { orgId: string };
      changes?: Record<string, unknown>;
    };
    expect(createdJson.applied).toBe(true);
    expect(createdJson.changes).toEqual({
      byChange: {
        [CHANGE]: {
          leafCount: { before: 0, after: 1 },
          startable: { before: 0, after: 1 },
        },
      },
    });

    const secondPreview = await runCLI(
      [
        'task',
        'create',
        '--id',
        '2',
        '--title',
        'Second task',
        '--criteria',
        '- Done',
        '--change',
        CHANGE,
        '--preview',
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(secondPreview.exitCode, secondPreview.stderr + secondPreview.stdout).toBe(0);
    const secondPreviewJson = JSON.parse(secondPreview.stdout) as { previewHash: string };
    expect(secondPreviewJson).not.toHaveProperty('changes');

    const createdText = await runCLI(
      [
        'task',
        'create',
        '--id',
        '2',
        '--title',
        'Second task',
        '--criteria',
        '- Done',
        '--change',
        CHANGE,
        '--preview-hash',
        secondPreviewJson.previewHash,
      ],
      { cwd: rootDir }
    );
    expect(createdText.exitCode, createdText.stderr + createdText.stdout).toBe(0);
    expect(createdText.stdout).toContain('Leaf tasks: 1 → 2');
    expect(createdText.stdout).toContain('Startable: 1 → 2');

    const firstId = createdJson.details.orgId;

    const editedJson = await runCLI(
      ['task', 'edit', `id:${firstId}`, '--title', 'First task renamed', '--change', CHANGE, '--json'],
      { cwd: rootDir }
    );
    expect(editedJson.exitCode, editedJson.stderr + editedJson.stdout).toBe(0);
    expect(JSON.parse(editedJson.stdout)).not.toHaveProperty('changes');

    const editedText = await runCLI(
      ['task', 'edit', `id:${firstId}`, '--title', 'First task renamed again', '--change', CHANGE],
      { cwd: rootDir }
    );
    expect(editedText.exitCode, editedText.stderr + editedText.stdout).toBe(0);
    expect(editedText.stdout).not.toContain('Leaf tasks:');
    expect(editedText.stdout).not.toContain('Startable:');
  });

  it('reports net leafCount delta on task split commit and omits delta on preview', async () => {
    await writeTasks(
      [
        '* TODO Train model',
        ':PROPERTIES:',
        `:ID: ${ID_A}`,
        ':HANDLE: train-model',
        ':END:',
      ].join('\n')
    );

    const parts = JSON.stringify([
      { slug: 'fetch-data', title: 'Fetch data' },
      { slug: 'fit-weights', title: 'Fit weights', dependsOn: ['fetch-data'] },
    ]);

    const preview = await runCLI(
      ['task', 'split', `id:${ID_A}`, '--input', parts, '--change', CHANGE, '--preview', '--json'],
      { cwd: rootDir }
    );
    expect(preview.exitCode, preview.stderr + preview.stdout).toBe(0);
    const previewJson = JSON.parse(preview.stdout) as { previewHash: string };
    expect(previewJson).not.toHaveProperty('changes');

    const previewText = await runCLI(
      ['task', 'split', `id:${ID_A}`, '--input', parts, '--change', CHANGE, '--preview'],
      { cwd: rootDir }
    );
    expect(previewText.exitCode, previewText.stderr + previewText.stdout).toBe(0);
    expect(previewText.stdout).not.toContain('Leaf tasks:');
    expect(previewText.stdout).not.toContain('Startable:');

    const commit = await runCLI(
      [
        'task',
        'split',
        `id:${ID_A}`,
        '--input',
        parts,
        '--change',
        CHANGE,
        '--preview-hash',
        previewJson.previewHash,
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(commit.exitCode, commit.stderr + commit.stdout).toBe(0);
    expect(JSON.parse(commit.stdout).changes).toEqual({
      byChange: {
        [CHANGE]: {
          leafCount: { before: 1, after: 2 },
        },
      },
    });
  });

  it('omits unchanged leafCount when dependency add changes only startable', async () => {
    await writeTasks(
      [
        '* TODO Task A',
        ':PROPERTIES:',
        `:ID: ${ID_A}`,
        ':HANDLE: task-a',
        ':END:',
        '* TODO Task B',
        ':PROPERTIES:',
        `:ID: ${ID_B}`,
        ':HANDLE: task-b',
        ':END:',
      ].join('\n')
    );

    const addDep = await runCLI(
      ['task', 'dependency', 'add', `id:${ID_B}`, `id:${ID_A}`, '--change', CHANGE, '--json'],
      { cwd: rootDir }
    );
    expect(addDep.exitCode, addDep.stderr + addDep.stdout).toBe(0);
    const addJson = JSON.parse(addDep.stdout) as { changes?: Record<string, unknown> };
    expect(addJson.changes).toEqual({
      byChange: {
        [CHANGE]: {
          startable: { before: 2, after: 1 },
        },
      },
    });

    const removeDep = await runCLI(
      ['task', 'dependency', 'remove', `id:${ID_B}`, `id:${ID_A}`, '--change', CHANGE],
      { cwd: rootDir }
    );
    expect(removeDep.exitCode, removeDep.stderr + removeDep.stdout).toBe(0);
    expect(removeDep.stdout).toContain('Startable: 1 → 2');
    expect(removeDep.stdout).not.toContain('Leaf tasks:');
  });

  it('reports one net delta on task batch commit and omits delta on rejected batch', async () => {
    await writeTasks(
      [
        '* TODO Task A',
        ':PROPERTIES:',
        `:ID: ${ID_A}`,
        ':HANDLE: task-a',
        ':END:',
        '* TODO Task B',
        ':PROPERTIES:',
        `:ID: ${ID_B}`,
        ':HANDLE: task-b',
        ':END:',
        '* TODO Task C',
        ':PROPERTIES:',
        `:ID: ${ID_C}`,
        ':HANDLE: task-c',
        `:DEPENDS_ON: ${ID_A}`,
        ':END:',
      ].join('\n')
    );

    const rejected = await runCLI(
      [
        'task',
        'batch',
        '--action',
        'start',
        '--task',
        `id:${ID_A}`,
        '--task',
        `id:${ID_C}`,
        '--change',
        CHANGE,
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(rejected.exitCode).not.toBe(0);
    expect(JSON.parse(rejected.stdout)).not.toHaveProperty('changes');

    const committed = await runCLI(
      [
        'task',
        'batch',
        '--action',
        'start',
        '--task',
        `id:${ID_A}`,
        '--task',
        `id:${ID_B}`,
        '--change',
        CHANGE,
        '--json',
      ],
      { cwd: rootDir }
    );
    expect(committed.exitCode, committed.stderr + committed.stdout).toBe(0);
    expect(JSON.parse(committed.stdout).changes).toEqual({
      byChange: {
        [CHANGE]: {
          startable: { before: 2, after: 0 },
        },
      },
    });
  });

  it('keeps read-only queries free of write-delta summaries', async () => {
    await writeTasks(
      [
        '* TODO Task A',
        ':PROPERTIES:',
        `:ID: ${ID_A}`,
        ':HANDLE: task-a',
        ':END:',
      ].join('\n')
    );

    const listRes = await runCLI(['change', 'list', '--json'], { cwd: rootDir });
    expect(listRes.exitCode, listRes.stderr + listRes.stdout).toBe(0);
    const listJson = JSON.parse(listRes.stdout) as { changes: unknown };
    expect(Array.isArray(listJson.changes)).toBe(true);

    const showRes = await runCLI(['change', 'show', CHANGE, '--json'], { cwd: rootDir });
    expect(showRes.exitCode, showRes.stderr + showRes.stdout).toBe(0);
    expect(showRes.stdout).not.toContain('byChange');
    expect(showRes.stdout).not.toContain('leafCount');
  });
});
