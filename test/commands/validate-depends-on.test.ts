import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const ID_ALPHA = '018f47e2-8c32-7ab1-920a-5d4823918c01';
const ID_BETA = '018f47e2-8c32-7ab1-920a-5d4823918c02';
const ID_GAMMA = '018f47e2-8c32-7ab1-920a-5d4823918c03';
const ID_DELTA = '018f47e2-8c32-7ab1-920a-5d4823918c04';
const ID_ARCHIVED = '018f47e2-8c32-7ab1-920a-5d4823918c09';
const ID_MISSING = '018f47e2-8c32-7ab1-920a-5d4823918cff';

async function writeChange(
  baseDir: string,
  dirName: string,
  opts: { id: string; slug: string; state: string; dependsOn?: string[] }
): Promise<string> {
  const changeDir = path.join(baseDir, dirName);
  await fs.mkdir(changeDir, { recursive: true });
  const lines = [
    'schema: spec-driven-org',
    `id: ${opts.id}`,
    `slug: ${opts.slug}`,
    `state: ${opts.state}`,
    'created: 2026-12-27',
    'skip_specs: true',
  ];
  if (opts.dependsOn && opts.dependsOn.length > 0) {
    lines.push('depends_on:');
    for (const dep of opts.dependsOn) {
      lines.push(`  - ${dep}`);
    }
  }
  await fs.writeFile(path.join(changeDir, '.tspec.yaml'), `${lines.join('\n')}\n`, 'utf-8');
  return changeDir;
}

describe('change validate depends_on checks', () => {
  let rootDir: string;
  let changesDir: string;
  let archiveDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-validate-deps-'));
    changesDir = path.join(rootDir, 'tspec', 'changes');
    archiveDir = path.join(changesDir, 'archive');
    await fs.mkdir(path.join(rootDir, 'tspec', 'specs'), { recursive: true });
    await fs.mkdir(archiveDir, { recursive: true });
    await fs.writeFile(path.join(rootDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf-8');
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('accepts valid active, archived, mixed-case, and diamond DAG depends_on references', async () => {
    await writeChange(archiveDir, '2026-12-20-archived-one', {
      id: ID_ARCHIVED,
      slug: 'archived-one',
      state: 'completed',
    });
    await writeChange(changesDir, 'alpha', {
      id: ID_ALPHA,
      slug: 'alpha',
      state: 'active',
      dependsOn: [ID_ARCHIVED.toUpperCase()],
    });
    await writeChange(changesDir, 'beta', {
      id: ID_BETA,
      slug: 'beta',
      state: 'active',
      dependsOn: [ID_ALPHA],
    });
    await writeChange(changesDir, 'gamma', {
      id: ID_GAMMA,
      slug: 'gamma',
      state: 'active',
      dependsOn: [ID_ALPHA],
    });
    await writeChange(changesDir, 'delta', {
      id: ID_DELTA,
      slug: 'delta',
      state: 'active',
      dependsOn: [ID_BETA, ID_GAMMA],
    });

    const res = await runCLI(['change', 'validate', '--all', '--strict', '--no-cache', '--json'], {
      cwd: rootDir,
    });
    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.summary.totals).toEqual({ items: 4, passed: 4, failed: 0 });
  });

  it('rejects a dangling depends_on UUID in both single and bulk validation', async () => {
    await writeChange(changesDir, 'alpha', {
      id: ID_ALPHA,
      slug: 'alpha',
      state: 'active',
      dependsOn: [ID_MISSING],
    });

    const single = await runCLI(['change', 'validate', 'alpha', '--strict', '--json'], {
      cwd: rootDir,
    });
    expect(single.exitCode).toBe(1);
    const singleReport = JSON.parse(single.stdout).items[0];
    expect(singleReport.valid).toBe(false);
    expect(singleReport.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: '.tspec.yaml',
          line: 8,
          message: expect.stringContaining(`Dangling depends_on reference '${ID_MISSING}'`),
        }),
      ])
    );

    const bulk = await runCLI(['change', 'validate', '--all', '--strict', '--no-cache', '--json'], {
      cwd: rootDir,
    });
    expect(bulk.exitCode).toBe(1);
    expect(JSON.parse(bulk.stdout).summary.totals.failed).toBe(1);
  });

  it('rejects self-dependency including mixed-case UUIDs', async () => {
    await writeChange(changesDir, 'alpha', {
      id: ID_ALPHA,
      slug: 'alpha',
      state: 'active',
      dependsOn: [ID_ALPHA.toUpperCase()],
    });

    const res = await runCLI(['change', 'validate', 'alpha', '--strict', '--json'], {
      cwd: rootDir,
    });
    expect(res.exitCode).toBe(1);
    const item = JSON.parse(res.stdout).items[0];
    expect(item.valid).toBe(false);
    expect(item.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: '.tspec.yaml',
          line: 8,
          message: expect.stringContaining('Self-dependency in depends_on'),
        }),
      ])
    );
  });

  it('rejects a 2-node depends_on cycle across active changes', async () => {
    await writeChange(changesDir, 'alpha', {
      id: ID_ALPHA,
      slug: 'alpha',
      state: 'active',
      dependsOn: [ID_BETA],
    });
    await writeChange(changesDir, 'beta', {
      id: ID_BETA,
      slug: 'beta',
      state: 'active',
      dependsOn: [ID_ALPHA],
    });

    const res = await runCLI(['change', 'validate', '--all', '--strict', '--no-cache', '--json'], {
      cwd: rootDir,
    });
    expect(res.exitCode).toBe(1);
    const parsed = JSON.parse(res.stdout);
    expect(parsed.summary.totals).toEqual({ items: 2, passed: 0, failed: 2 });
    const alphaIssues = parsed.items.find((i: { id: string }) => i.id === 'alpha').issues;
    expect(alphaIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: '.tspec.yaml',
          line: 8,
          message: expect.stringContaining('Cyclic depends_on dependency: alpha -> beta -> alpha'),
        }),
      ])
    );
  });

  it('rejects a 3-node depends_on cycle in single-change validation without blaming non-cycle downstream', async () => {
    await writeChange(changesDir, 'alpha', {
      id: ID_ALPHA,
      slug: 'alpha',
      state: 'active',
      dependsOn: [ID_BETA],
    });
    await writeChange(changesDir, 'beta', {
      id: ID_BETA,
      slug: 'beta',
      state: 'active',
      dependsOn: [ID_GAMMA],
    });
    await writeChange(changesDir, 'gamma', {
      id: ID_GAMMA,
      slug: 'gamma',
      state: 'active',
      dependsOn: [ID_ALPHA],
    });
    await writeChange(changesDir, 'delta', {
      id: ID_DELTA,
      slug: 'delta',
      state: 'active',
      dependsOn: [ID_ALPHA],
    });

    const single = await runCLI(['change', 'validate', 'alpha', '--strict', '--json'], {
      cwd: rootDir,
    });
    expect(single.exitCode).toBe(1);
    expect(JSON.parse(single.stdout).items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: '.tspec.yaml',
          message: expect.stringContaining('alpha -> beta -> gamma -> alpha'),
        }),
      ])
    );

    const delta = await runCLI(['change', 'validate', 'delta', '--strict', '--json'], {
      cwd: rootDir,
    });
    expect(delta.exitCode).toBe(0);
  });

  it('detects newly dangling depends_on even when incremental cache is warm', async () => {
    const upstreamDir = await writeChange(changesDir, 'alpha', {
      id: ID_ALPHA,
      slug: 'alpha',
      state: 'active',
    });
    await writeChange(changesDir, 'beta', {
      id: ID_BETA,
      slug: 'beta',
      state: 'active',
      dependsOn: [ID_ALPHA],
    });

    const first = await runCLI(['change', 'validate', 'beta', '--strict', '--json'], {
      cwd: rootDir,
    });
    expect(first.exitCode).toBe(0);

    await fs.rm(upstreamDir, { recursive: true, force: true });

    const second = await runCLI(['change', 'validate', 'beta', '--strict', '--json'], {
      cwd: rootDir,
    });
    expect(second.exitCode).toBe(1);
    expect(JSON.parse(second.stdout).items[0].issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'ERROR',
          path: '.tspec.yaml',
          message: expect.stringContaining(`Dangling depends_on reference '${ID_ALPHA}'`),
        }),
      ])
    );
  });
});
