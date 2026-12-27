import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCLI } from '../helpers/run-cli.js';

describe('tspec change dependency', () => {
  let rootDir: string;
  let changesDir: string;

  const idA = '10000000-0000-4000-8000-000000000001';
  const idB = '10000000-0000-4000-8000-000000000002';
  const idC = '10000000-0000-4000-8000-000000000003';
  const idDone = '10000000-0000-4000-8000-000000000004';
  const missingId = '99999999-9999-4999-8999-999999999999';

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-change-dep-'));
    changesDir = path.join(rootDir, 'tspec', 'changes');
    await fs.mkdir(changesDir, { recursive: true });
    await fs.writeFile(
      path.join(rootDir, 'tspec', 'config.yaml'),
      'schema: spec-driven-org\n',
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  async function writeChange(
    slug: string,
    id: string,
    state: 'planning' | 'active' | 'aborted' | 'completed' | 'cancelled',
    options: { dependsOn?: string[]; archivedDir?: string } = {}
  ): Promise<string> {
    const dir = options.archivedDir
      ? path.join(changesDir, 'archive', options.archivedDir)
      : path.join(changesDir, slug);
    await fs.mkdir(dir, { recursive: true });
    const meta = [
      'schema: spec-driven-org',
      `id: ${id}`,
      `slug: ${slug}`,
      `state: ${state}`,
      'created: 2026-12-27',
      ...(options.dependsOn
        ? ['depends_on:', ...options.dependsOn.map((dep) => `  - ${dep}`)]
        : []),
      '',
    ].join('\n');
    await fs.writeFile(path.join(dir, '.tspec.yaml'), meta, 'utf-8');
    return dir;
  }

  it('supports list, add, remove, and set (including --clear) with slug and UUID resolution', async () => {
    await writeChange('alpha', idA, 'active');
    await writeChange('beta', idB, 'planning');
    await writeChange('gamma', idC, 'active');
    await writeChange('done-change', idDone, 'completed', { archivedDir: '2026-12-27-done-change' });

    const emptyList = await runCLI(['change', 'dependency', 'list', 'alpha', '--json'], { cwd: rootDir });
    expect(emptyList.exitCode, emptyList.stderr).toBe(0);
    expect(JSON.parse(emptyList.stdout)).toMatchObject({
      change: 'alpha',
      id: idA,
      dependencies: [],
    });

    const addRes = await runCLI(
      ['change', 'dependency', 'add', 'alpha', 'beta', idDone, '--json'],
      { cwd: rootDir }
    );
    expect(addRes.exitCode, addRes.stderr).toBe(0);
    expect(JSON.parse(addRes.stdout)).toMatchObject({
      change: 'alpha',
      changed: true,
      added: [idB, idDone],
      dependencies: [
        { id: idB, slug: 'beta', state: 'planning', status: 'blocked' },
        { id: idDone, slug: 'done-change', state: 'completed', status: 'satisfied' },
      ],
    });

    const listText = await runCLI(['change', 'dependency', 'list', 'alpha'], { cwd: rootDir });
    expect(listText.exitCode, listText.stderr).toBe(0);
    expect(listText.stdout).toContain('beta');
    expect(listText.stdout).toContain('blocked');
    expect(listText.stdout).toContain('done-change');
    expect(listText.stdout).toContain('satisfied');

    const removeRes = await runCLI(['change', 'dependency', 'remove', 'alpha', 'beta', '--json'], {
      cwd: rootDir,
    });
    expect(removeRes.exitCode, removeRes.stderr).toBe(0);
    expect(JSON.parse(removeRes.stdout)).toMatchObject({
      changed: true,
      removed: [idB],
      dependencies: [{ id: idDone, slug: 'done-change', state: 'completed', status: 'satisfied' }],
    });

    const setRes = await runCLI(['change', 'dependency', 'set', 'alpha', 'gamma', '--json'], {
      cwd: rootDir,
    });
    expect(setRes.exitCode, setRes.stderr).toBe(0);
    expect(JSON.parse(setRes.stdout)).toMatchObject({
      changed: true,
      dependencies: [{ id: idC, slug: 'gamma', state: 'active', status: 'blocked' }],
    });

    const clearRes = await runCLI(['change', 'dependency', 'set', 'alpha', '--clear', '--json'], {
      cwd: rootDir,
    });
    expect(clearRes.exitCode, clearRes.stderr).toBe(0);
    expect(JSON.parse(clearRes.stdout)).toMatchObject({
      changed: true,
      dependencies: [],
    });
    const metaAfterClear = await fs.readFile(path.join(changesDir, 'alpha', '.tspec.yaml'), 'utf-8');
    expect(metaAfterClear).not.toContain('depends_on');
  });

  it('rejects self-dependency, dangling references, cycles, and conflicting set flags without mutating metadata', async () => {
    await writeChange('alpha', idA, 'active');
    await writeChange('beta', idB, 'active', { dependsOn: [idA] });
    await writeChange('gamma', idC, 'active', { dependsOn: [idB] });
    const alphaMetaPath = path.join(changesDir, 'alpha', '.tspec.yaml');
    const before = await fs.readFile(alphaMetaPath, 'utf-8');

    const selfRes = await runCLI(['change', 'dependency', 'add', 'alpha', 'alpha', '--json'], {
      cwd: rootDir,
    });
    expect(selfRes.exitCode).toBe(1);
    expect(JSON.parse(selfRes.stdout).status[0].code).toBe('self_dependency');

    const danglingSlug = await runCLI(['change', 'dependency', 'add', 'alpha', 'no-such-change', '--json'], {
      cwd: rootDir,
    });
    expect(danglingSlug.exitCode).toBe(1);
    expect(JSON.parse(danglingSlug.stdout).status[0].code).toBe('dangling_dependency');

    const danglingUuid = await runCLI(['change', 'dependency', 'set', 'alpha', missingId, '--json'], {
      cwd: rootDir,
    });
    expect(danglingUuid.exitCode).toBe(1);
    expect(JSON.parse(danglingUuid.stdout).status[0].code).toBe('dangling_dependency');

    const cycleRes = await runCLI(['change', 'dependency', 'add', 'alpha', 'gamma', '--json'], {
      cwd: rootDir,
    });
    expect(cycleRes.exitCode).toBe(1);
    const cycleJson = JSON.parse(cycleRes.stdout);
    expect(cycleJson.status[0].code).toBe('cyclic_dependency');
    expect(cycleJson.status[0].message).toContain('alpha -> gamma -> beta -> alpha');

    const conflictSet = await runCLI(
      ['change', 'dependency', 'set', 'alpha', 'beta', '--clear', '--json'],
      { cwd: rootDir }
    );
    expect(conflictSet.exitCode).toBe(1);
    expect(JSON.parse(conflictSet.stdout).status[0].code).toBe('conflicting_options');

    const emptySet = await runCLI(['change', 'dependency', 'set', 'alpha', '--json'], {
      cwd: rootDir,
    });
    expect(emptySet.exitCode).toBe(1);
    expect(JSON.parse(emptySet.stdout).status[0].code).toBe('missing_dependency');

    expect(await fs.readFile(alphaMetaPath, 'utf-8')).toBe(before);
  });

  it('allows removing a dangling UUID already recorded in depends_on', async () => {
    await writeChange('alpha', idA, 'active', { dependsOn: [missingId] });

    const listRes = await runCLI(['change', 'dependency', 'list', 'alpha', '--json'], { cwd: rootDir });
    expect(listRes.exitCode).toBe(0);
    expect(JSON.parse(listRes.stdout).dependencies).toEqual([
      { id: missingId, slug: null, state: null, status: 'dangling' },
    ]);

    const removeRes = await runCLI(['change', 'dependency', 'remove', 'alpha', missingId, '--json'], {
      cwd: rootDir,
    });
    expect(removeRes.exitCode).toBe(0);
    expect(JSON.parse(removeRes.stdout)).toMatchObject({
      changed: true,
      removed: [missingId],
      dependencies: [],
    });
  });
});
