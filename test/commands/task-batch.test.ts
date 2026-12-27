import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

describe('tspec task batch removal', () => {
  let cwd: string;
  let sourcePath: string;
  const initialSource = [
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '* TODO Batch A',
    ':PROPERTIES:',
    ':ID: batch-a',
    ':END:',
    '*** Criteria',
    'Batch A criterion',
    '',
  ].join('\n');

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-task-batch-removed-'));
    const changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 01950000-0000-7000-8000-000000000020',
        'slug: demo',
        'state: active',
        'created: "2026-01-01"',
        '',
      ].join('\n')
    );
    sourcePath = path.join(changeDir, 'tasks.org');
    await fs.writeFile(sourcePath, initialSource);
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('rejects tspec task batch as an unknown command without modifying tasks.org', async () => {
    const textResult = await runCLI(
      ['task', 'batch', '--action', 'start', '--task', 'id:batch-a', '--change', 'demo'],
      { cwd }
    );
    expect(textResult.exitCode).toBe(1);
    expect(textResult.stderr + textResult.stdout).toContain("unknown command 'batch'");

    const jsonResult = await runCLI(
      ['task', 'batch', '--action', 'start', '--task', 'id:batch-a', '--change', 'demo', '--json'],
      { cwd }
    );
    expect(jsonResult.exitCode).toBe(1);
    const payload = JSON.parse(jsonResult.stdout);
    expect(payload.status[0]).toMatchObject({
      severity: 'error',
      code: 'unknown_command',
    });
    expect(payload.status[0].message).toContain("unknown command 'batch'");

    expect(await fs.readFile(sourcePath, 'utf-8')).toBe(initialSource);
  });
});
