import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'yaml';
import { runCLI } from '../helpers/run-cli.js';

const UPSTREAM_ID = '44444444-4444-4444-8444-444444444401';
const FEATURE_ID = '44444444-4444-4444-8444-444444444402';
const TASK_ID = '55555555-5555-4555-8555-555555555501';

async function seedValidOrgChange(
  baseDir: string,
  slug: string,
  id: string,
  state: 'planning' | 'active' | 'aborted' | 'completed' | 'cancelled',
  options: {
    taskState?: 'TODO' | 'DOING';
    emptyTasks?: boolean;
    dependsOn?: string[];
    skipSpecs?: boolean;
  } = {}
): Promise<string> {
  const dir = path.join(baseDir, slug);
  await fs.mkdir(dir, { recursive: true });
  const metaLines = [
    'schema: spec-driven-org',
    `id: ${id}`,
    `slug: ${slug}`,
    `state: ${state}`,
    'created: 2026-12-27',
    ...(options.skipSpecs ? ['skip_specs: true'] : []),
    ...(options.dependsOn && options.dependsOn.length > 0
      ? ['depends_on:', ...options.dependsOn.map((dep) => `  - ${dep}`)]
      : []),
    '',
  ];
  await fs.writeFile(path.join(dir, '.tspec.yaml'), metaLines.join('\n'), 'utf8');
  await fs.writeFile(
    path.join(dir, 'proposal.org'),
    `#+TITLE: ${slug}\n* Why\nLifecycle test.\n* What Changes\n- Update state.\n`,
    'utf8'
  );
  if (!options.emptyTasks) {
    await fs.writeFile(
      path.join(dir, 'tasks.org'),
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        `* ${options.taskState ?? 'TODO'} Execute work`,
        ':PROPERTIES:',
        `:ID: ${TASK_ID}`,
        ':HANDLE: execute-work',
        ':END:',
        '** Criteria',
        '- Work completes',
        '',
      ].join('\n'),
      'utf8'
    );
  }
  return dir;
}

describe('tspec change activate, abort, and reopen', () => {
  let root: string;
  let changesDir: string;
  let archiveDir: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-change-lifecycle-'));
    changesDir = path.join(root, 'tspec', 'changes');
    archiveDir = path.join(changesDir, 'archive');
    await fs.mkdir(archiveDir, { recursive: true });
    await fs.mkdir(path.join(root, 'tspec', 'specs'), { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('activates a valid planning change, aborts it in place when stopped, and reopens it back to active', async () => {
    await seedValidOrgChange(archiveDir, '2026-12-26-upstream', UPSTREAM_ID, 'completed', {
      skipSpecs: true,
    });
    const featureDir = await seedValidOrgChange(changesDir, 'feature-a', FEATURE_ID, 'planning', {
      dependsOn: [UPSTREAM_ID],
      skipSpecs: true,
    });

    const activated = await runCLI(['change', 'activate', 'feature-a', '--json'], { cwd: root });
    expect(activated.exitCode, activated.stdout + activated.stderr).toBe(0);
    expect(JSON.parse(activated.stdout)).toMatchObject({
      change: 'feature-a',
      action: 'activate',
      fromState: 'planning',
      state: 'active',
      changes: { active: { before: 0, after: 1 } },
      next: 'tspec task next --start --change feature-a --json',
    });
    expect(
      (yaml.parse(await fs.readFile(path.join(featureDir, '.tspec.yaml'), 'utf8')) as { state: string }).state
    ).toBe('active');

    const aborted = await runCLI(['change', 'abort', 'feature-a'], { cwd: root });
    expect(aborted.exitCode, aborted.stderr).toBe(0);
    expect(aborted.stdout).toContain('feature-a: active → aborted');
    expect(aborted.stdout).toContain('Active changes: 1 → 0');
    await expect(fs.stat(featureDir)).resolves.toBeDefined();
    expect(
      (yaml.parse(await fs.readFile(path.join(featureDir, '.tspec.yaml'), 'utf8')) as { state: string }).state
    ).toBe('aborted');

    const reopened = await runCLI(['change', 'reopen', 'feature-a', '--json'], { cwd: root });
    expect(reopened.exitCode, reopened.stdout + reopened.stderr).toBe(0);
    expect(JSON.parse(reopened.stdout)).toMatchObject({
      change: 'feature-a',
      action: 'reopen',
      fromState: 'aborted',
      state: 'active',
      changes: { active: { before: 0, after: 1 } },
    });
    expect(
      (yaml.parse(await fs.readFile(path.join(featureDir, '.tspec.yaml'), 'utf8')) as { state: string }).state
    ).toBe('active');
    expect(await fs.readFile(path.join(featureDir, 'tasks.org'), 'utf8')).toContain('* TODO Execute work');
  }, 30_000);

  it('prints the task start Next hint after activating a planning change in text mode', async () => {
    await seedValidOrgChange(changesDir, 'hint-a', '88888888-8888-4888-8888-888888888801', 'planning', {
      skipSpecs: true,
    });

    const activated = await runCLI(['change', 'activate', 'hint-a'], { cwd: root });
    expect(activated.exitCode, activated.stdout + activated.stderr).toBe(0);
    expect(activated.stdout).toContain('Next: tspec task next --start --change hint-a --json');
  }, 30_000);

  it('rejects empty task trees, unsatisfied dependencies, executing abort targets, invalid states, and legacy metadata without writing', async () => {
    const emptyPlan = await seedValidOrgChange(changesDir, 'empty-plan', '66666666-6666-4666-8666-666666666601', 'planning', {
      emptyTasks: true,
      skipSpecs: true,
    });
    const blockedPlan = await seedValidOrgChange(changesDir, 'blocked-plan', '66666666-6666-4666-8666-666666666602', 'planning', {
      dependsOn: ['77777777-7777-4777-8777-777777777799'],
      skipSpecs: true,
    });
    const running = await seedValidOrgChange(changesDir, 'running-change', '66666666-6666-4666-8666-666666666603', 'active', {
      taskState: 'DOING',
      skipSpecs: true,
    });
    const doneChange = await seedValidOrgChange(changesDir, 'done-change', '66666666-6666-4666-8666-666666666604', 'completed', {
      skipSpecs: true,
    });
    const legacyChange = await seedValidOrgChange(changesDir, 'legacy-change', '66666666-6666-4666-8666-666666666605', 'planning', {
      skipSpecs: true,
    });
    await fs.writeFile(path.join(legacyChange, '.openspec.yaml'), 'schema: spec-driven\n', 'utf8');

    const cases: Array<{ args: string[]; code: string; metaPath?: string; expectedState?: string }> = [
      { args: ['change', 'activate', 'empty-plan', '--json'], code: 'missing_tasks', metaPath: path.join(emptyPlan, '.tspec.yaml'), expectedState: 'planning' },
      { args: ['change', 'activate', 'blocked-plan', '--json'], code: 'unsatisfied_change_dependency', metaPath: path.join(blockedPlan, '.tspec.yaml'), expectedState: 'planning' },
      { args: ['change', 'abort', 'running-change', '--json'], code: 'execution_not_stopped', metaPath: path.join(running, '.tspec.yaml'), expectedState: 'active' },
      { args: ['change', 'abort', 'empty-plan', '--json'], code: 'invalid_change_state' },
      { args: ['change', 'reopen', 'done-change', '--json'], code: 'invalid_change_state', metaPath: path.join(doneChange, '.tspec.yaml'), expectedState: 'completed' },
      { args: ['change', 'activate', 'legacy-change', '--json'], code: 'invalid_change_metadata' },
      { args: ['change', 'activate', 'no-such-change', '--json'], code: 'change_not_found' },
    ];

    for (const testCase of cases) {
      const res = await runCLI(testCase.args, { cwd: root });
      expect(res.exitCode, `Expected failure for ${testCase.args.join(' ')}`).toBe(1);
      expect(JSON.parse(res.stdout).status[0].code).toBe(testCase.code);
      if (testCase.metaPath && testCase.expectedState) {
        const meta = yaml.parse(await fs.readFile(testCase.metaPath, 'utf8')) as { state: string };
        expect(meta.state).toBe(testCase.expectedState);
      }
    }
  }, 30_000);
});
