import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { runCLI } from '../helpers/run-cli.js';

describe('top-level status retirement', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-status-retired-'));
    await fs.mkdir(path.join(tempDir, 'tspec', 'changes'), { recursive: true });
    await fs.writeFile(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n');
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it.each([
    ['status'],
    ['status', '--all'],
    ['status', '--change', 'demo'],
    ['change', 'status'],
  ])('rejects %s as an unknown command', async (...args) => {
    const textResult = await runCLI(args, { cwd: tempDir });
    expect(textResult.exitCode).toBe(1);
    expect(textResult.stderr + textResult.stdout).toContain("unknown command 'status'");

    const jsonResult = await runCLI([...args, '--json'], { cwd: tempDir });
    expect(jsonResult.exitCode).toBe(1);
    const payload = JSON.parse(jsonResult.stdout);
    expect(payload.status[0]).toMatchObject({
      severity: 'error',
      code: 'unknown_command',
    });
    expect(payload.status[0].message).toContain("unknown command 'status'");
  });
});
