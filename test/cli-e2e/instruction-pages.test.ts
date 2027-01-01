import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runCLI } from '../helpers/run-cli.js';

const temporaryDirectories: string[] = [];

async function createProject(): Promise<string> {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'instruction-cli-'));
  temporaryDirectories.push(projectRoot);
  return projectRoot;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  );
});

describe('tspec instruction', () => {
  it('lists only root entries as compact summaries without change context', async () => {
    const projectRoot = await createProject();
    const result = await runCLI(['instruction', '--list', '--json'], { cwd: projectRoot });

    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    const entries = JSON.parse(result.stdout) as Array<Record<string, unknown>>;
    expect(entries.map((entry) => entry.id)).toContain('design');
    expect(entries).toContainEqual({ id: 'task', hasChildren: true });
    expect(entries.map((entry) => entry.id)).toContain('specs');
    expect(entries.map((entry) => entry.id)).toContain('clarify');
    expect(entries.every((entry) => typeof entry.id === 'string' && !entry.id.includes('.'))).toBe(true);
    expect(entries.every((entry) => !('file' in entry) && !('body' in entry))).toBe(true);
    const bare = await runCLI(['instruction', '--json'], { cwd: projectRoot });
    expect(bare.exitCode).toBe(0);
    expect(JSON.parse(bare.stdout)).toEqual(entries);
  }, 60_000);

  it('returns a summary for an exact id and the full entry for --content', async () => {
    const projectRoot = await createProject();
    const summary = await runCLI(['instruction', 'task.dependency', '--json'], {
      cwd: projectRoot,
    });
    const content = await runCLI(['instruction', 'task.dependency', '--content', '--json'], {
      cwd: projectRoot,
    });
    const summaryText = await runCLI(['instruction', 'task.dependency'], { cwd: projectRoot });
    const contentText = await runCLI(['instruction', 'task.dependency', '--content'], {
      cwd: projectRoot,
    });

    expect(summary.exitCode, summary.stdout + summary.stderr).toBe(0);
    expect(JSON.parse(summary.stdout)).toEqual({
      id: 'task.dependency',
      description: 'Define dependencies between existing tasks without editing the task body.',
    });
    expect(summaryText.stdout).toContain('id: task.dependency');
    expect(summaryText.stdout).toContain('use --content for full text');

    expect(content.exitCode, content.stdout + content.stderr).toBe(0);
    const dependencyBody = [
      'Use `tspec task dependency add`, `remove`, `set`, and `list` for task relationships. For cross-Change work, express the dependency at the task level by putting the other Change\'s ID or a specific Task UUID in `:DEPENDS_ON:` on the dependent task. This gates only that task and keeps independent sibling tasks startable.',
      '',
      'Next: tspec instruction task.dependency.example1 --content',
      '',
    ].join('\n');
    expect(JSON.parse(content.stdout)).toEqual({
      id: 'task.dependency',
      description: 'Define dependencies between existing tasks without editing the task body.',
      file: 'task/dependency.md',
      body: dependencyBody,
    });
    expect(contentText.stdout).toBe(dependencyBody);
    expect(contentText.stdout).not.toContain('---');
  }, 60_000);

  it('lists one directory level and keeps file discovery recursive', async () => {
    const projectRoot = await createProject();
    const prefix = await runCLI(['instruction', 'task', '--json'], { cwd: projectRoot });
    const specs = await runCLI(['instruction', 'specs', '--json'], { cwd: projectRoot });
    const specsList = await runCLI(['instruction', 'specs', '--list', '--json'], {
      cwd: projectRoot,
    });
    const filtered = await runCLI(['instruction', '--prefix', 'role-contract', '--json'], {
      cwd: projectRoot,
    });
    const deeper = await runCLI(['instruction', 'task.dependency', '--list', '--json'], { cwd: projectRoot });
    const leaf = await runCLI(['instruction', 'clarify', '--list', '--json'], { cwd: projectRoot });
    const files = await runCLI(['instruction', '--files', '--json'], { cwd: projectRoot });
    const taskFiles = await runCLI(['instruction', '--files', '--prefix', 'task', '--json'], {
      cwd: projectRoot,
    });

    expect(prefix.exitCode, prefix.stdout + prefix.stderr).toBe(0);
    const taskIds = (JSON.parse(prefix.stdout) as Array<{ id: string }>).map((entry) => entry.id);
    expect(taskIds).toEqual(
      expect.arrayContaining(['task.dependency', 'task.start'])
    );
    expect(taskIds.every((id) => /^task\.[^.]+$/.test(id))).toBe(true);
    expect(JSON.parse(prefix.stdout)).toContainEqual({
      id: 'task.dependency',
      description: 'Define dependencies between existing tasks without editing the task body.',
      hasChildren: true,
    });
    expect(deeper.exitCode).toBe(0);
    expect(JSON.parse(deeper.stdout)).toEqual([
      expect.objectContaining({ id: 'task.dependency.example1', hasChildren: false }),
    ]);
    expect(leaf.exitCode).toBe(0);
    expect(JSON.parse(leaf.stdout)).toEqual([]);
    expect(JSON.parse(specs.stdout)).toEqual({
      id: 'specs',
      description: 'Draft observable spec deltas using Requirements, Constraints, and Scenarios.',
    });
    expect(specsList.exitCode, specsList.stdout + specsList.stderr).toBe(0);
    expect((JSON.parse(specsList.stdout) as Array<{ id: string }>).map((entry) => entry.id)).toEqual([
      'specs.review',
    ]);
    expect(filtered.exitCode, filtered.stdout + filtered.stderr).toBe(0);
    expect(
      (JSON.parse(filtered.stdout) as Array<{ id: string }>).map((entry) => entry.id).sort()
    ).toEqual([
      'role-contract.executor',
      'role-contract.planner',
      'role-contract.solo',
      'role-contract.verifier',
    ]);
    expect(files.exitCode, files.stdout + files.stderr).toBe(0);
    const filePaths = JSON.parse(files.stdout) as string[];
    expect(filePaths).toContain('design.md');
    expect(filePaths).toContain('task/dependency.md');
    expect(filePaths.every((filePath) => !path.isAbsolute(filePath))).toBe(true);
    expect(taskFiles.exitCode, taskFiles.stdout + taskFiles.stderr).toBe(0);
    const taskFilePaths = JSON.parse(taskFiles.stdout) as string[];
    expect(taskFilePaths).toEqual(
      expect.arrayContaining(['task/dependency.md', 'task/dependency/example1.md'])
    );
    expect(taskFilePaths.every((filePath) => filePath.startsWith('task/'))).toBe(true);
  }, 60_000);

  it('rejects unknown ids and prefix content requests with the documented diagnostic', async () => {
    const projectRoot = await createProject();
    const missing = await runCLI(['instruction', 'missing.topic', '--json'], {
      cwd: projectRoot,
    });
    expect(missing.exitCode).toBe(1);
    expect(JSON.parse(missing.stdout)).toEqual({
      status: [
        {
          severity: 'error',
          code: 'unknown_instruction_key',
          message: "unknown instruction id 'missing.topic'; run tspec instruction --list",
          target: 'missing.topic',
        },
      ],
    });

    const prefixContent = await runCLI(['instruction', 'task', '--content', '--json'], {
      cwd: projectRoot,
    });
    expect(prefixContent.exitCode).toBe(1);
    expect(JSON.parse(prefixContent.stdout)).toEqual({
      status: [
        {
          severity: 'error',
          code: 'unknown_instruction_key',
          message: "unknown instruction id 'task'; run tspec instruction --list",
          target: 'task',
        },
      ],
    });
  }, 60_000);

  it('rejects conflicting options and removed workflow options', async () => {
    const projectRoot = await createProject();
    for (const args of [
      ['instruction', 'task.dependency', '--list', '--content', '--json'],
      ['instruction', 'task.dependency', '--files', '--content', '--json'],
      ['instruction', 'task.dependency', '--files', '--list', '--json'],
      ['instruction', '--content', '--json'],
    ]) {
      const result = await runCLI(args, { cwd: projectRoot });
      expect(result.exitCode, args.join(' ')).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toMatch(
        /mutually exclusive|Missing required <id>/
      );
    }

    for (const option of [
      ['--change', 'demo'],
      ['--schema', 'spec-driven'],
      ['--role', 'solo'],
      ['--detail', 'instruction'],
      ['--full'],
    ]) {
      const result = await runCLI(
        ['instruction', 'task.dependency', ...option, '--json'],
        { cwd: projectRoot }
      );
      expect(result.exitCode, option.join(' ')).toBe(1);
      expect(JSON.parse(result.stdout).status[0]).toMatchObject({ code: 'unknown_option' });
    }

    const plural = await runCLI(['instructions', '--list', '--json'], { cwd: projectRoot });
    expect(plural.exitCode).toBe(1);
    expect(JSON.parse(plural.stdout).status[0]).toMatchObject({ code: 'unknown_command' });
  }, 60_000);

  it('serves the design and specs instruction pages', async () => {
    const projectRoot = await createProject();
    const design = await runCLI(['instruction', 'design', '--content', '--json'], {
      cwd: projectRoot,
    });
    const specs = await runCLI(['instruction', 'specs', '--content', '--json'], {
      cwd: projectRoot,
    });

    expect(design.exitCode, design.stdout + design.stderr).toBe(0);
    const designPage = JSON.parse(design.stdout) as { body: string };
    for (const heading of [
      '* Context',
      '* Architecture & Module Breakdown',
      '* Approach',
      '* Risks & Boundaries',
    ]) {
      expect(designPage.body).toContain(heading);
    }
    expect(designPage.body).toContain('tspec change init <name> design');

    expect(specs.exitCode, specs.stdout + specs.stderr).toBe(0);
    const specsPage = JSON.parse(specs.stdout) as { body: string };
    expect(specsPage.body).toContain('tspec instruction specs.review --content');
  }, 60_000);
});
