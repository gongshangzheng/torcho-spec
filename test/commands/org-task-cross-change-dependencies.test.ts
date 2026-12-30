import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 60_000 });

const CHANGE_A_ID = '11111111-1111-4111-8111-111111111111';
const CHANGE_B_ID = '22222222-2222-4222-8222-222222222222';
const TASK_A_TARGET = 'aaaaaaaa-1111-4111-8111-111111111111';
const TASK_A_SIBLING = 'aaaaaaaa-2222-4222-8222-222222222222';
const TASK_B_DEPENDENT = 'bbbbbbbb-1111-4111-8111-111111111111';
const TASK_B_SIBLING = 'bbbbbbbb-2222-4222-8222-222222222222';
const CRITERIA = 'Target A passes.';

interface Workspace {
  root: string;
  changeA: string;
  changeB: string;
  tasksA: string;
  tasksB: string;
}

async function writeChange(
  workspace: string,
  slug: string,
  id: string,
  state = 'active'
): Promise<{ changeDir: string; tasksPath: string }> {
  const changeDir = path.join(workspace, 'tspec', 'changes', slug);
  const tasksPath = path.join(changeDir, 'tasks.org');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(
    path.join(changeDir, '.tspec.yaml'),
    [
      'schema: spec-driven-org',
      `id: ${id}`,
      `slug: ${slug}`,
      `state: ${state}`,
      'created: 2026-12-30',
      'skip_specs: true',
      '',
    ].join('\n'),
    'utf-8'
  );
  await fs.writeFile(
    path.join(changeDir, 'proposal.org'),
    ['* Why', `Exercise ${slug} dependencies.`, '', '* What Changes', 'No spec deltas.', ''].join('\n'),
    'utf-8'
  );
  return { changeDir, tasksPath };
}

function taskHeader(): string[] {
  return [
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
  ];
}

function verifiedTask(id: string, handle: string, title: string, criteria: string): string[] {
  return [
    `* VERIFY ${title}`,
    ':PROPERTIES:',
    `:ID: ${id}`,
    `:HANDLE: ${handle}`,
    ':DRIVER: driver-a',
    ':END:',
    '** Criteria',
    criteria,
    '** Evidences',
    '*** [PASS] 2026-12-30T00:00:00.000Z Verified target',
    ':PROPERTIES:',
    ':ID: cccccccc-1111-4111-8111-111111111111',
    ':SLUG: verified-target',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${computeCriteriaSha256(criteria)}`,
    ':RECORDED_AT: 2026-12-30T00:00:00.000Z',
    ':END:',
    'Verified target work.',
  ];
}

function todoTask(
  id: string,
  handle: string,
  title: string,
  options: { dependsOn?: string; criteria?: string } = {}
): string[] {
  return [
    `* TODO ${title}`,
    ':PROPERTIES:',
    `:ID: ${id}`,
    `:HANDLE: ${handle}`,
    ...(options.dependsOn ? [`:DEPENDS_ON: ${options.dependsOn}`] : []),
    ':END:',
    ...(options.criteria === undefined
      ? []
      : ['** Criteria', options.criteria]),
  ];
}

async function createWorkspace(): Promise<Workspace> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-cross-change-deps-'));
  await fs.mkdir(path.join(root, 'tspec', 'specs'), { recursive: true });
  await fs.mkdir(path.join(root, 'tspec', 'changes', 'archive'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'tspec', 'config.yaml'),
    'schema: spec-driven-org\n',
    'utf-8'
  );
  const { changeDir: changeA, tasksPath: tasksA } = await writeChange(
    root,
    'alpha',
    CHANGE_A_ID
  );
  const { changeDir: changeB, tasksPath: tasksB } = await writeChange(
    root,
    'beta',
    CHANGE_B_ID
  );
  return { root, changeA, changeB, tasksA, tasksB };
}

function groupTasks(payload: unknown, change: string): string[] {
  const groups = (payload as {
    groups: Array<{ change: string; tasks: Array<{ task: string }> }>;
  }).groups;
  return groups.find((entry) => entry.change === change)?.tasks.map((entry) => entry.task) ?? [];
}

describe('cross-Change Task dependencies', () => {
  let workspace: Workspace;

  beforeEach(async () => {
    workspace = await createWorkspace();
  });

  afterEach(async () => {
    await fs.rm(workspace.root, { recursive: true, force: true });
  });

  it('blocks only the cross-Change dependent task and keeps its sibling startable', async () => {
    await fs.writeFile(
      workspace.tasksA,
      [
        ...taskHeader(),
        ...verifiedTask(TASK_A_TARGET, 'target-a', 'Target A', CRITERIA),
        ...todoTask(TASK_A_SIBLING, 'sibling-a', 'Sibling A', { criteria: 'Sibling A passes.' }),
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      workspace.tasksB,
      [
        ...taskHeader(),
        ...todoTask(TASK_B_DEPENDENT, 'dependent-b', 'Dependent B', {
          dependsOn: 'alpha/target-a',
          criteria: 'Dependent B passes.',
        }),
        ...todoTask(TASK_B_SIBLING, 'sibling-b', 'Sibling B', { criteria: 'Sibling B passes.' }),
        '',
      ].join('\n'),
      'utf-8'
    );

    const before = await runCLI(['task', 'next', '--change', 'alpha,beta', '--json'], {
      cwd: workspace.root,
    });
    expect(before.exitCode, before.stdout + before.stderr).toBe(0);
    const beforePayload = JSON.parse(before.stdout);
    expect(groupTasks(beforePayload, 'alpha')).toEqual(['sibling-a']);
    expect(groupTasks(beforePayload, 'beta')).toEqual(['sibling-b']);
    expect(before.stdout).not.toContain('"task": "dependent-b"');

    const accept = await runCLI(
      ['task', 'accept', `id:${TASK_A_TARGET}`, '--recorder', 'tester-1', '--change', 'alpha', '--json'],
      { cwd: workspace.root }
    );
    expect(accept.exitCode, accept.stdout + accept.stderr).toBe(0);

    const after = await runCLI(['task', 'next', '--change', 'alpha,beta', '--json'], {
      cwd: workspace.root,
    });
    expect(after.exitCode, after.stdout + after.stderr).toBe(0);
    const afterPayload = JSON.parse(after.stdout);
    expect(groupTasks(afterPayload, 'alpha')).toEqual(['sibling-a']);
    expect(groupTasks(afterPayload, 'beta')).toEqual(['dependent-b', 'sibling-b']);
  });

  it('unblocks a Task that depends on a Change ID while its sibling remains startable', async () => {
    await fs.writeFile(
      workspace.tasksA,
      [...taskHeader(), ...todoTask(TASK_A_SIBLING, 'sibling-a', 'Sibling A'), ''].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      workspace.tasksB,
      [
        ...taskHeader(),
        ...todoTask(TASK_B_DEPENDENT, 'dependent-b', 'Depends on Change A', {
          dependsOn: CHANGE_A_ID,
        }),
        ...todoTask(TASK_B_SIBLING, 'sibling-b', 'Sibling B'),
        '',
      ].join('\n'),
      'utf-8'
    );

    const before = await runCLI(['task', 'next', '--change', 'alpha,beta', '--json'], {
      cwd: workspace.root,
    });
    expect(before.exitCode, before.stdout + before.stderr).toBe(0);
    expect(groupTasks(JSON.parse(before.stdout), 'beta')).toEqual(['sibling-b']);

    const metadataPath = path.join(workspace.changeA, '.tspec.yaml');
    const metadata = await fs.readFile(metadataPath, 'utf-8');
    await fs.writeFile(metadataPath, metadata.replace('state: active', 'state: completed'), 'utf-8');

    const after = await runCLI(['task', 'next', '--change', 'beta', '--json'], {
      cwd: workspace.root,
    });
    expect(after.exitCode, after.stdout + after.stderr).toBe(0);
    expect(groupTasks(JSON.parse(after.stdout), 'beta')).toEqual(['dependent-b', 'sibling-b']);
  });

  it('rejects a cross-Change dependency cycle during validation', async () => {
    await fs.writeFile(
      workspace.tasksA,
      [
        ...taskHeader(),
        ...todoTask(TASK_A_TARGET, 'target-a', 'Target A', {
          dependsOn: `beta/${TASK_B_DEPENDENT}`,
        }),
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      workspace.tasksB,
      [
        ...taskHeader(),
        ...todoTask(TASK_B_DEPENDENT, 'dependent-b', 'Dependent B', {
          dependsOn: `alpha/${TASK_A_TARGET}`,
        }),
        '',
      ].join('\n'),
      'utf-8'
    );

    const res = await runCLI(
      ['change', 'validate', '--all', '--strict', '--no-cache', '--json'],
      { cwd: workspace.root }
    );
    expect(res.exitCode).toBe(1);
    expect(res.stdout).toContain('Cross-Change dependency cycle');
    expect(JSON.parse(res.stdout).summary.totals.failed).toBeGreaterThan(0);
  });

  it('rejects a Task depending on its own Change ID as a cycle', async () => {
    await fs.writeFile(
      workspace.tasksA,
      [
        ...taskHeader(),
        ...todoTask(TASK_A_TARGET, 'target-a', 'Target A', {
          dependsOn: CHANGE_A_ID,
        }),
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      workspace.tasksB,
      [...taskHeader(), ...todoTask(TASK_B_SIBLING, 'sibling-b', 'Sibling B'), ''].join('\n'),
      'utf-8'
    );

    const res = await runCLI(
      ['change', 'validate', 'alpha', '--strict', '--no-cache', '--json'],
      { cwd: workspace.root }
    );
    expect(res.exitCode).toBe(1);
    expect(res.stdout).toContain('Cross-Change dependency cycle');
  });
});
