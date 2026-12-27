import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { runCLI } from '../helpers/run-cli.js';

const HEADER = [
  '#+TITLE: Tasks',
  '#+STARTUP: num',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  '',
].join('\n');

function doneLeaf(id: string, handle: string, title: string): string {
  const criteria = '- Done';
  return [
    `* DONE ${title}`,
    ':PROPERTIES:',
    `:ID: ${id}`,
    `:HANDLE: ${handle}`,
    ':END:',
    '** Criteria',
    criteria,
    '** Evidences',
    '*** [PASS] 2026-12-27T00:00:00.000Z Verified',
    ':PROPERTIES:',
    `:ID: 9${id.slice(1)}`,
    ':SLUG: rec-1',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)}`,
    ':RECORDED_AT: 2026-12-27T00:00:00.000Z',
    ':END:',
    'Passed.',
  ].join('\n');
}

function leaf(state: string, id: string, handle: string, title: string, deps?: string): string {
  return [
    `* ${state} ${title}`,
    ':PROPERTIES:',
    `:ID: ${id}`,
    `:HANDLE: ${handle}`,
    ...(deps ? [`:DEPENDS_ON: ${deps}`] : []),
    ':END:',
  ].join('\n');
}

describe('change list 4-column summary table (entry-8)', () => {
  let rootDir: string;
  let changesDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-list-summary-'));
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
    state: 'active' | 'planning' | 'aborted' | 'completed' | 'cancelled',
    options: { dependsOn?: string[]; tasks?: string } = {}
  ): Promise<void> {
    const dir = path.join(changesDir, slug);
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
    if (options.tasks !== undefined) {
      await fs.writeFile(path.join(dir, 'tasks.org'), `${HEADER}${options.tasks}\n`, 'utf-8');
    }
  }

  it('renders empty active list with visible counts and all-zero counts', async () => {
    const zeroText = await runCLI(['change', 'list'], { cwd: rootDir });
    expect(zeroText.exitCode, zeroText.stderr).toBe(0);
    expect(zeroText.stdout).toContain('ACTIVE CHANGE');
    expect(zeroText.stdout).toContain('Active: 0 · Planning: 0 · Aborted: 0  (--state <state>)');

    const zeroJson = JSON.parse(
      (await runCLI(['change', 'list', '--json'], { cwd: rootDir })).stdout
    ) as { changes: unknown[]; counts: Record<string, number> };
    expect(zeroJson.changes).toEqual([]);
    expect(zeroJson.counts).toEqual({ active: 0, planning: 0, aborted: 0 });

    await writeChange('plan-a', '30000000-0000-4000-8000-000000000001', 'planning');
    await writeChange('plan-b', '30000000-0000-4000-8000-000000000002', 'planning');
    await writeChange('abort-a', '30000000-0000-4000-8000-000000000003', 'aborted');
    await writeChange('done-a', '30000000-0000-4000-8000-000000000004', 'completed');

    const text = await runCLI(['change', 'list'], { cwd: rootDir });
    expect(text.exitCode, text.stderr).toBe(0);
    expect(text.stdout).toContain('Active: 0 · Planning: 2 · Aborted: 1  (--state <state>)');
    expect(text.stdout).not.toContain('plan-a');
    expect(text.stdout).not.toContain('abort-a');
    expect(text.stdout).not.toContain('done-a');

    const json = JSON.parse(
      (await runCLI(['change', 'list', '--json'], { cwd: rootDir })).stdout
    ) as { changes: unknown[]; counts: Record<string, number> };
    expect(json.changes).toEqual([]);
    expect(json.counts).toEqual({ active: 0, planning: 2, aborted: 1 });
  });

  it('shows startable leaves with independent aborted leaves, single aborted root blocker, visible depends_on, cycle nulls, running/verifying/ready states, and blank attention', async () => {
    const dep1 = '40000000-0000-4000-8000-000000000001';
    const dep2 = '40000000-0000-4000-8000-000000000002';
    const dep3 = '40000000-0000-4000-8000-000000000003';
    const hiddenDep = '40000000-0000-4000-8000-000000000099';

    await writeChange('cli-core', dep1, 'planning');
    await writeChange('cli-store', dep2, 'planning');
    await writeChange('cli-ui', dep3, 'planning');

    await writeChange('a-clean', '50000000-0000-4000-8000-000000000001', 'active', {
      tasks: [
        leaf('TODO', '60000000-0000-4000-8000-000000000001', 't-1', 'T1'),
        leaf('TODO', '60000000-0000-4000-8000-000000000002', 't-2', 'T2'),
      ].join('\n'),
    });

    await writeChange('b-deps', '50000000-0000-4000-8000-000000000002', 'active', {
      dependsOn: [dep1, dep2, dep3, hiddenDep],
      tasks: leaf('TODO', '60000000-0000-4000-8000-000000000003', 't-3', 'T3'),
    });

    await writeChange('c-aborted', '50000000-0000-4000-8000-000000000003', 'active', {
      tasks: [
        doneLeaf('60000000-0000-4000-8000-000000000011', 'd-1', 'D1'),
        leaf('TODO', '60000000-0000-4000-8000-000000000012', 't-12', 'T12'),
        leaf('ABORTED', '60000000-0000-4000-8000-000000000013', 'a-1', 'A1'),
        leaf('ABORTED', '60000000-0000-4000-8000-000000000014', 'a-2', 'A2'),
      ].join('\n'),
    });

    await writeChange('d-root-aborted', '50000000-0000-4000-8000-000000000004', 'active', {
      tasks: [
        leaf('ABORTED', '60000000-0000-4000-8000-000000000021', 'prepare-data', 'Prepare'),
        leaf('TODO', '60000000-0000-4000-8000-000000000022', 'down-1', 'Down 1', '60000000-0000-4000-8000-000000000021'),
        leaf('TODO', '60000000-0000-4000-8000-000000000023', 'down-2', 'Down 2', '60000000-0000-4000-8000-000000000021'),
      ].join('\n'),
    });

    await writeChange('e-cycle', '50000000-0000-4000-8000-000000000005', 'active', {
      tasks: [
        leaf('TODO', '60000000-0000-4000-8000-000000000031', 'c-1', 'C1', '60000000-0000-4000-8000-000000000032'),
        leaf('TODO', '60000000-0000-4000-8000-000000000032', 'c-2', 'C2', '60000000-0000-4000-8000-000000000031'),
      ].join('\n'),
    });

    await writeChange('f-running', '50000000-0000-4000-8000-000000000006', 'active', {
      tasks: [
        leaf('DOING', '60000000-0000-4000-8000-000000000041', 'r-1', 'R1'),
        leaf('DOING', '60000000-0000-4000-8000-000000000042', 'r-2', 'R2'),
      ].join('\n'),
    });

    await writeChange('g-verifying', '50000000-0000-4000-8000-000000000007', 'active', {
      tasks: leaf('VERIFY', '60000000-0000-4000-8000-000000000051', 'v-1', 'V1'),
    });

    await writeChange('h-ready', '50000000-0000-4000-8000-000000000008', 'active', {
      tasks: doneLeaf('60000000-0000-4000-8000-000000000061', 'done-1', 'Done 1'),
    });

    // Unmigrated directory without .tspec.yaml must not pollute counts or changes.
    await fs.mkdir(path.join(changesDir, 'unmigrated'), { recursive: true });
    await fs.writeFile(path.join(changesDir, 'unmigrated', 'tasks.md'), '- [ ] legacy\n', 'utf-8');

    const jsonRes = await runCLI(['change', 'list', '--sort', 'name', '--json'], { cwd: rootDir });
    expect(jsonRes.exitCode, jsonRes.stderr).toBe(0);
    const payload = JSON.parse(jsonRes.stdout) as {
      changes: Array<{
        name: string;
        completedTasks: number;
        totalTasks: number;
        startableLeaves: number | null;
        attention: { code: string; slug?: string; count?: number; remaining: number } | null;
      }>;
      counts: { active: number; planning: number; aborted: number };
      warnings?: Array<{ code: string; name: string }>;
    };

    expect(payload.counts).toEqual({ active: 8, planning: 3, aborted: 0 });
    expect(payload.warnings).toEqual([
      expect.objectContaining({ code: 'invalid_lifecycle_metadata', name: 'unmigrated' }),
    ]);

    const byName = new Map(payload.changes.map((c) => [c.name, c]));
    expect(byName.get('a-clean')).toMatchObject({ completedTasks: 0, totalTasks: 2, startableLeaves: 2, attention: null });
    expect(byName.get('b-deps')).toMatchObject({ completedTasks: 0, totalTasks: 1, startableLeaves: 0, attention: { code: 'depends_on', slug: 'cli-core', remaining: 2 } });
    expect(byName.get('c-aborted')).toMatchObject({ completedTasks: 1, totalTasks: 4, startableLeaves: 1, attention: { code: 'aborted', count: 2, remaining: 0 } });
    expect(byName.get('d-root-aborted')).toMatchObject({ completedTasks: 0, totalTasks: 3, startableLeaves: 0, attention: { code: 'blocked_by_aborted', slug: 'prepare-data', remaining: 0 } });
    expect(byName.get('e-cycle')).toMatchObject({ completedTasks: 0, totalTasks: 2, startableLeaves: null, attention: { code: 'dependency_cycle', remaining: 0 } });
    expect(byName.get('f-running')).toMatchObject({ completedTasks: 0, totalTasks: 2, startableLeaves: 0, attention: { code: 'running', count: 2, remaining: 0 } });
    expect(byName.get('g-verifying')).toMatchObject({ completedTasks: 0, totalTasks: 1, startableLeaves: 0, attention: { code: 'verifying', count: 1, remaining: 0 } });
    expect(byName.get('h-ready')).toMatchObject({ completedTasks: 1, totalTasks: 1, startableLeaves: 0, attention: { code: 'ready_to_archive', remaining: 0 } });

    const textRes = await runCLI(['change', 'list', '--sort', 'name'], { cwd: rootDir });
    expect(textRes.exitCode, textRes.stderr).toBe(0);
    expect(textRes.stdout).toMatch(/^ACTIVE CHANGE\s+PROGRESS\s+STARTABLE\s+ATTENTION$/m);
    expect(textRes.stdout).toContain('depends on cli-core +2');
    expect(textRes.stdout).toContain('2 aborted');
    expect(textRes.stdout).toContain('blocked by prepare-data (aborted)');
    expect(textRes.stdout).toMatch(/e-cycle\s+0\/2\s+—\s+dependency cycle/);
    expect(textRes.stdout).toContain('2 running');
    expect(textRes.stdout).toContain('1 verifying');
    expect(textRes.stdout).toContain('ready to archive');
    expect(textRes.stdout).toContain('Active: 8 · Planning: 3 · Aborted: 0  (--state <state>)');
    expect(textRes.stdout).toContain('Warning: unmigrated: invalid lifecycle metadata:');
  });

  it('filters changes by --state, keeps three-state counts invariant, surfaces archive paths for terminal states, and rejects invalid --state values', async () => {
    await writeChange('plan-1', '70000000-0000-4000-8000-000000000001', 'planning');
    await writeChange('plan-2', '70000000-0000-4000-8000-000000000002', 'planning');
    await writeChange('abort-1', '70000000-0000-4000-8000-000000000003', 'aborted');
    await writeChange('live-1', '70000000-0000-4000-8000-000000000004', 'active');

    const completedArchive = path.join(changesDir, 'archive', '2026-12-27-done-1');
    await fs.mkdir(completedArchive, { recursive: true });
    await fs.writeFile(
      path.join(completedArchive, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 70000000-0000-4000-8000-000000000005',
        'slug: done-1',
        'state: completed',
        'created: 2026-12-27',
        '',
      ].join('\n'),
      'utf-8'
    );

    const cancelledArchive = path.join(changesDir, 'archive', '2026-12-27-cancel-1');
    await fs.mkdir(cancelledArchive, { recursive: true });
    await fs.writeFile(
      path.join(cancelledArchive, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 70000000-0000-4000-8000-000000000006',
        'slug: cancel-1',
        'state: cancelled',
        'created: 2026-12-27',
        '',
      ].join('\n'),
      'utf-8'
    );

    const expectedCounts = { active: 1, planning: 2, aborted: 1 };

    const planningJsonRes = await runCLI(['change', 'list', '--state', 'planning', '--sort', 'name', '--json'], { cwd: rootDir });
    expect(planningJsonRes.exitCode, planningJsonRes.stderr).toBe(0);
    const planningJson = JSON.parse(planningJsonRes.stdout);
    expect(planningJson.counts).toEqual(expectedCounts);
    expect(planningJson.changes.map((c: { name: string; state: string }) => ({ name: c.name, state: c.state }))).toEqual([
      { name: 'plan-1', state: 'planning' },
      { name: 'plan-2', state: 'planning' },
    ]);

    const planningTextRes = await runCLI(['change', 'list', '--state', 'planning', '--sort', 'name'], { cwd: rootDir });
    expect(planningTextRes.exitCode, planningTextRes.stderr).toBe(0);
    expect(planningTextRes.stdout).toContain('PLANNING CHANGE');
    expect(planningTextRes.stdout).not.toContain('ACTIVE CHANGE');
    expect(planningTextRes.stdout).toContain('plan-1');
    expect(planningTextRes.stdout).toContain('plan-2');
    expect(planningTextRes.stdout).not.toContain('abort-1');
    expect(planningTextRes.stdout).toContain('Active: 1 · Planning: 2 · Aborted: 1  (--state <state>)');

    const abortedJsonRes = await runCLI(['change', 'list', '--state', 'aborted', '--json'], { cwd: rootDir });
    expect(abortedJsonRes.exitCode, abortedJsonRes.stderr).toBe(0);
    const abortedJson = JSON.parse(abortedJsonRes.stdout);
    expect(abortedJson.counts).toEqual(expectedCounts);
    expect(abortedJson.changes.map((c: { name: string }) => c.name)).toEqual(['abort-1']);

    const completedJsonRes = await runCLI(['change', 'list', '--state', 'completed', '--json'], { cwd: rootDir });
    expect(completedJsonRes.exitCode, completedJsonRes.stderr).toBe(0);
    const completedJson = JSON.parse(completedJsonRes.stdout);
    expect(completedJson.counts).toEqual(expectedCounts);
    expect(completedJson.changes).toEqual([
      expect.objectContaining({
        name: 'done-1',
        state: 'completed',
        archivePath: 'changes/archive/2026-12-27-done-1',
      }),
    ]);

    const cancelledTextRes = await runCLI(['change', 'list', '--state', 'cancelled'], { cwd: rootDir });
    expect(cancelledTextRes.exitCode, cancelledTextRes.stderr).toBe(0);
    expect(cancelledTextRes.stdout).toContain('CANCELLED CHANGE');
    expect(cancelledTextRes.stdout).toContain('cancel-1');
    expect(cancelledTextRes.stdout).toContain('changes/archive/2026-12-27-cancel-1');

    const invalidStateJson = await runCLI(['change', 'list', '--state', 'bogus', '--json'], { cwd: rootDir });
    expect(invalidStateJson.exitCode).toBe(1);
    expect(JSON.parse(invalidStateJson.stdout).status[0].message).toContain("Invalid --state value 'bogus'");

    const conflictFlag = await runCLI(['change', 'list', '--state', 'planning', '--archived', '--json'], { cwd: rootDir });
    expect(conflictFlag.exitCode).toBe(1);
    expect(JSON.parse(conflictFlag.stdout).status[0].message).toContain('Cannot combine --state');
  });
});
