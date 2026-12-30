import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

const DESIGN_HEADINGS = [
  '* Context',
  '* Architecture & Module Breakdown',
  '* Approach',
  '* Risks & Boundaries',
];

interface InitPayload {
  change: string;
  schema: string;
  artifacts: Array<{ id: string; outputPath: string }>;
  next: string;
  root: { path: string; source: string };
}

describe('tspec change init', () => {
  let rootDir: string;
  let projectDir: string;
  let scratchDir: string;
  let env: Record<string, string>;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-change-init-e2e-'));
    projectDir = path.join(rootDir, 'project');
    scratchDir = path.join(rootDir, 'scratch');
    await fs.mkdir(path.join(projectDir, 'tspec', 'changes'), { recursive: true });
    await fs.writeFile(
      path.join(projectDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
    await fs.mkdir(scratchDir, { recursive: true });
    env = {
      HOME: path.join(rootDir, 'home'),
      USERPROFILE: path.join(rootDir, 'home'),
      XDG_CONFIG_HOME: path.join(rootDir, 'config'),
      XDG_DATA_HOME: path.join(rootDir, 'data'),
      NO_COLOR: '1',
      OPEN_SPEC_INTERACTIVE: '0',
    };
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  async function createChange(name: string): Promise<string> {
    const created = await runCLI(
      ['change', 'new', name, '--clarified', '--json'],
      { cwd: projectDir, env }
    );
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    return (JSON.parse(created.stdout) as { change: { path: string } }).change.path;
  }

  it('scaffolds official design and tasks templates into an existing change', async () => {
    const changeDir = await createChange('add-caching');
    const metadataBefore = await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8');

    const result = await runCLI(
      ['change', 'init', 'add-caching', 'design,tasks', '--json'],
      { cwd: projectDir, env }
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    const payload = JSON.parse(result.stdout) as InitPayload;
    expect(payload.change).toBe('add-caching');
    expect(payload.schema).toBe('spec-driven-org');
    expect(payload.artifacts.map((artifact) => artifact.id)).toEqual(['design', 'tasks']);
    expect(payload.artifacts.map((artifact) => artifact.outputPath)).toEqual([
      path.join(changeDir, 'design.org'),
      path.join(changeDir, 'tasks.org'),
    ]);
    expect(payload.next).toBe('tspec change validate add-caching --strict');
    expect(payload.root.path).toBe(await fs.realpath(projectDir));

    const design = await fs.readFile(path.join(changeDir, 'design.org'), 'utf-8');
    const headings = design.split('\n').filter((line) => line.startsWith('* '));
    expect(headings).toEqual(DESIGN_HEADINGS);
    const tasks = await fs.readFile(path.join(changeDir, 'tasks.org'), 'utf-8');
    expect(tasks).toContain('#+TSPEC_TASK_MODEL: workflow-v1');
    expect(await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8')).toBe(metadataBefore);
  });

  it('resolves the root through -C and accepts repeated positional artifacts', async () => {
    const changeDir = await createChange('via-flag');

    const result = await runCLI(
      ['change', 'init', 'via-flag', 'design', 'tasks', '-C', projectDir, '--json'],
      { cwd: scratchDir, env }
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect((JSON.parse(result.stdout) as InitPayload).artifacts).toHaveLength(2);
    await expect(fs.access(path.join(changeDir, 'design.org'))).resolves.toBeUndefined();
    await expect(fs.access(path.join(changeDir, 'tasks.org'))).resolves.toBeUndefined();
  });

  it('refuses to overwrite an existing artifact and leaves it untouched', async () => {
    const changeDir = await createChange('keep-existing');
    const designPath = path.join(changeDir, 'design.org');
    await fs.writeFile(designPath, '* Context\n\nHand written.\n', 'utf-8');

    const result = await runCLI(
      ['change', 'init', 'keep-existing', 'design,tasks', '--json'],
      { cwd: projectDir, env }
    );
    expect(result.exitCode).toBe(1);
    const failure = JSON.parse(result.stdout) as {
      artifacts: unknown[];
      status: Array<{ code: string; message: string }>;
    };
    expect(failure.artifacts).toEqual([]);
    expect(failure.status[0].code).toBe('change_error');
    expect(failure.status[0].message).toContain("Artifact 'design' already exists");
    expect(await fs.readFile(designPath, 'utf-8')).toBe('* Context\n\nHand written.\n');
    await expect(fs.access(path.join(changeDir, 'tasks.org'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects unknown artifacts and missing changes without writing', async () => {
    const changeDir = await createChange('guard');
    const before = (await fs.readdir(changeDir)).sort();

    const unknown = await runCLI(['change', 'init', 'guard', 'nope', '--json'], {
      cwd: projectDir,
      env,
    });
    expect(unknown.exitCode).toBe(1);
    expect(JSON.parse(unknown.stdout).status[0].message).toContain(
      "Unknown artifact 'nope' for schema 'spec-driven-org'"
    );

    const missing = await runCLI(['change', 'init', 'absent', 'design', '--json'], {
      cwd: projectDir,
      env,
    });
    expect(missing.exitCode).toBe(1);
    expect(JSON.parse(missing.stdout).status[0].message).toContain("Change 'absent' not found");

    expect((await fs.readdir(changeDir)).sort()).toEqual(before);
  });

  it('matches the templates that change new --clarified --artifacts writes', async () => {
    const viaInit = await createChange('via-init');
    const init = await runCLI(['change', 'init', 'via-init', 'design,tasks', '--json'], {
      cwd: projectDir,
      env,
    });
    expect(init.exitCode, init.stdout + init.stderr).toBe(0);

    const viaNew = await runCLI(
      ['change', 'new', 'via-new', '--clarified', '--schema', 'spec-driven-org', '--artifacts', 'design,tasks', '--json'],
      { cwd: projectDir, env }
    );
    expect(viaNew.exitCode, viaNew.stdout + viaNew.stderr).toBe(0);
    const viaNewDir = (JSON.parse(viaNew.stdout) as { change: { path: string } }).change.path;
    for (const file of ['design.org', 'tasks.org']) {
      expect(await fs.readFile(path.join(viaInit, file), 'utf-8')).toBe(
        await fs.readFile(path.join(viaNewDir, file), 'utf-8')
      );
    }
  });
});
