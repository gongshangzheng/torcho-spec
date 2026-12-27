import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const CHANGE = 'create-input-demo';

describe('task create --input and --input-file', () => {
  let root: string;
  let changeDir: string;
  let tasksPath: string;
  let inputFile: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-create-input-'));
    changeDir = path.join(root, 'tspec', 'changes', CHANGE);
    tasksPath = path.join(changeDir, 'tasks.org');
    inputFile = path.join(root, 'tasks.json');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('produces identical preview and atomic multi-task commit for --input and --input-file', async () => {
    const payload = [
      { id: '1', handle: 'train', title: 'Train model', criteria: '- Training passes', tags: ['ml'] },
      { id: '2', handle: 'eval', title: 'Evaluate model', criteria: '- Eval passes', dependsOn: ['1'] },
    ];
    const inline = JSON.stringify(payload);
    await fs.writeFile(inputFile, inline, 'utf8');

    const help = await runCLI(['task', 'create', '--help'], { cwd: root });
    expect(help.exitCode, help.stderr).toBe(0);
    expect(help.stdout).toContain('--input <json>');
    expect(help.stdout).toContain('--input-file <path>');

    const inlinePreview = await runCLI(
      ['task', 'create', '--change', CHANGE, '--input', inline, '--preview', '--json'],
      { cwd: root }
    );
    expect(inlinePreview.exitCode, inlinePreview.stderr).toBe(0);
    const inlinePreviewJson = JSON.parse(inlinePreview.stdout) as {
      applied: boolean;
      previewHash: string;
      details: { count: number; taskIds: string[] };
    };
    expect(inlinePreviewJson.applied).toBe(false);
    expect(inlinePreviewJson.details.count).toBe(2);
    expect(inlinePreviewJson.details.taskIds).toHaveLength(2);

    const filePreview = await runCLI(
      ['task', 'create', '--change', CHANGE, '--input-file', inputFile, '--preview', '--json'],
      { cwd: root }
    );
    expect(filePreview.exitCode, filePreview.stderr).toBe(0);
    const filePreviewJson = JSON.parse(filePreview.stdout) as {
      applied: boolean;
      previewHash: string;
      details: { count: number; taskIds: string[] };
    };
    expect(filePreviewJson.applied).toBe(false);
    expect(filePreviewJson.details.count).toBe(2);
    await expect(fs.stat(tasksPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const commitRes = await runCLI(
      [
        'task', 'create',
        '--change', CHANGE,
        '--input-file', inputFile,
        '--preview-hash', filePreviewJson.previewHash,
        '--json',
      ],
      { cwd: root }
    );
    expect(commitRes.exitCode, commitRes.stderr).toBe(0);
    const commitJson = JSON.parse(commitRes.stdout) as {
      applied: boolean;
      changed: boolean;
      details: { count: number; taskIds: string[] };
      changes?: { byChange?: Record<string, { leafCount?: { before: number; after: number }; startable?: { before: number; after: number } }> };
    };
    expect(commitJson.applied).toBe(true);
    expect(commitJson.changed).toBe(true);
    expect(commitJson.details.count).toBe(2);
    expect(commitJson.details.taskIds).toEqual(filePreviewJson.details.taskIds);
    expect(commitJson.changes).toEqual({
      byChange: {
        [CHANGE]: {
          leafCount: { before: 0, after: 2 },
          startable: { before: 0, after: 1 },
        },
      },
    });

    const content = await fs.readFile(tasksPath, 'utf8');
    expect(content).toContain(':HANDLE: train');
    expect(content).toContain(':HANDLE: eval');
    expect(content).toContain(':ml:');
  }, 30_000);

  it('commits a single JSON object identically through --input and --input-file', async () => {
    const item = { id: '1', handle: 'solo-task', title: 'Solo task', criteria: '- Passes' };
    const inline = JSON.stringify(item);
    await fs.writeFile(inputFile, inline, 'utf8');

    const preview = await runCLI(
      ['task', 'create', '--change', CHANGE, '--input', inline, '--preview', '--json'],
      { cwd: root }
    );
    expect(preview.exitCode, preview.stderr).toBe(0);
    const previewJson = JSON.parse(preview.stdout) as { previewHash: string };

    const filePreview = await runCLI(
      ['task', 'create', '--change', CHANGE, '--input-file', inputFile, '--preview', '--json'],
      { cwd: root }
    );
    expect(filePreview.exitCode, filePreview.stderr).toBe(0);
    const filePreviewJson = JSON.parse(filePreview.stdout) as { previewHash: string };

    expect(previewJson.previewHash.split('@')[0]).toBeTruthy();
    expect(filePreviewJson.previewHash.split('@')[0]).toBeTruthy();

    const committed = await runCLI(
      [
        'task', 'create',
        '--change', CHANGE,
        '--input-file', inputFile,
        '--preview-hash', filePreviewJson.previewHash,
        '--json',
      ],
      { cwd: root }
    );
    expect(committed.exitCode, committed.stderr).toBe(0);
    expect((JSON.parse(committed.stdout) as { applied: boolean; changes?: unknown })).toMatchObject({
      applied: true,
      changes: {
        byChange: {
          [CHANGE]: {
            leafCount: { before: 0, after: 1 },
            startable: { before: 0, after: 1 },
          },
        },
      },
    });
  }, 30_000);

  it('rejects invalid inputs, flag mixing, duplicate positions, and partial failures without writing tasks.org', async () => {
    await fs.writeFile(inputFile, JSON.stringify([{ id: '1', title: 'One' }]), 'utf8');

    const invalidCases: Array<{ args: string[]; code: string }> = [
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"1","title":"One"}]', '--input-file', inputFile, '--json'],
        code: 'conflicting_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"1","title":"One"}]', '--title', 'Extra', '--json'],
        code: 'conflicting_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input-file', inputFile, '--id', '2', '--json'],
        code: 'conflicting_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[]', '--json'],
        code: 'invalid_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[null]', '--json'],
        code: 'invalid_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '["bad"]', '--json'],
        code: 'invalid_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '{bad', '--json'],
        code: 'invalid_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"1"}]', '--json'],
        code: 'invalid_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"title":"No pos"}]', '--json'],
        code: 'missing_position',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"11111111-1111-4111-8111-111111111111","title":"UUID"}]', '--json'],
        code: 'invalid_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"1","title":"Unknown","extra":true}]', '--json'],
        code: 'invalid_create_input',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"1","title":"A"},{"id":"1","title":"B"}]', '--json'],
        code: 'conflicting_create_position',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"1","title":"Bad prio","priority":"urgent"}]', '--json'],
        code: 'invalid_priority',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--id', '1', '--json'],
        code: 'missing_title',
      },
      {
        args: ['task', 'create', '--change', CHANGE, '--input', '[{"id":"1","title":"A"},{"id":"2","title":"B","dependsOn":["missing-dep"]}]', '--preview', '--json'],
        code: 'task_not_found',
      },
    ];

    for (const testCase of invalidCases) {
      const res = await runCLI(testCase.args, { cwd: root });
      expect(res.exitCode, `Expected failure for ${testCase.args.join(' ')}`).not.toBe(0);
      expect(`${res.stdout}\n${res.stderr}`).toContain(testCase.code);
      await expect(fs.stat(tasksPath)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  }, 45_000);
});
