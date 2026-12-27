import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

const PARENT_ID = '11111111-1111-4111-8111-111111111201';
const TRAIN_ID = '11111111-1111-4111-8111-111111111202';

describe('task property CLI commands', () => {
  let root: string;
  let changeDir: string;
  let tasksPath: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-property-cli-'));
    changeDir = path.join(root, 'tspec', 'changes', 'prop-demo');
    tasksPath = path.join(changeDir, 'tasks.org');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\nskip_specs: true\n', 'utf8');
    await fs.writeFile(
      tasksPath,
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        '* TODO Training group',
        ':PROPERTIES:',
        `:ID: ${PARENT_ID}`,
        ':HANDLE: training-group',
        ':END:',
        '** TODO Train model',
        ':PROPERTIES:',
        `:ID: ${TRAIN_ID}`,
        ':HANDLE: train-model',
        ':END:',
        '*** Criteria',
        '- Training completes',
        '',
      ].join('\n'),
      'utf8'
    );
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('exposes list, set, and unset in task help discovery', async () => {
    const taskHelp = await runCLI(['task', '--help'], { cwd: root });
    expect(taskHelp.exitCode, taskHelp.stderr).toBe(0);
    expect(taskHelp.stdout).toMatch(/^  property(?:\s|$)/m);

    const propertyHelp = await runCLI(['task', 'property', '--help'], { cwd: root });
    expect(propertyHelp.exitCode, propertyHelp.stderr).toBe(0);
    expect(propertyHelp.stdout).toMatch(/^  list(?:\s|$)/m);
    expect(propertyHelp.stdout).toMatch(/^  set(?:\s|$)/m);
    expect(propertyHelp.stdout).toMatch(/^  unset(?:\s|$)/m);
  });

  it('sets, lists declared and targeted fields, unsets, and keeps normal task show free of properties', async () => {
    const setRes = await runCLI(
      [
        'task',
        'property',
        'set',
        'train-model',
        '--change',
        'prop-demo',
        '--input',
        '{"fork":"blue-fox","worktree":"new"}',
        '--json',
      ],
      { cwd: root }
    );
    expect(setRes.exitCode, setRes.stderr).toBe(0);
    const setJson = JSON.parse(setRes.stdout) as {
      applied: boolean;
      changed: boolean;
      details: { properties: Record<string, string> };
    };
    expect(setJson.applied).toBe(true);
    expect(setJson.changed).toBe(true);
    expect(setJson.details.properties).toEqual({ fork: 'blue-fox', worktree: 'new' });

    const listAll = await runCLI(
      ['task', 'property', 'list', 'train-model', '--change', 'prop-demo', '--json'],
      { cwd: root }
    );
    expect(listAll.exitCode, listAll.stderr).toBe(0);
    expect((JSON.parse(listAll.stdout) as { properties: Record<string, string> }).properties).toEqual({
      fork: 'blue-fox',
      worktree: 'new',
    });

    const listFiltered = await runCLI(
      ['task', 'property', 'list', 'train-model', 'fork', 'driver', '--change', 'prop-demo', '--json'],
      { cwd: root }
    );
    expect(listFiltered.exitCode, listFiltered.stderr).toBe(0);
    expect((JSON.parse(listFiltered.stdout) as { properties: Record<string, string> }).properties).toEqual({
      fork: 'blue-fox',
    });

    const showNormal = await runCLI(
      ['task', 'show', 'train-model', '--change', 'prop-demo', '--json'],
      { cwd: root }
    );
    expect(showNormal.exitCode, showNormal.stderr).toBe(0);
    expect(showNormal.stdout).not.toContain('blue-fox');
    expect(showNormal.stdout).not.toContain(':FORK:');
    expect(showNormal.stdout).not.toContain(':WORKTREE:');

    const unsetRes = await runCLI(
      ['task', 'property', 'unset', 'train-model', 'fork', '--change', 'prop-demo', '--json'],
      { cwd: root }
    );
    expect(unsetRes.exitCode, unsetRes.stderr).toBe(0);
    const unsetJson = JSON.parse(unsetRes.stdout) as {
      applied: boolean;
      details: { properties: Record<string, string> };
    };
    expect(unsetJson.applied).toBe(true);
    expect(unsetJson.details.properties).toEqual({ worktree: 'new' });

    const content = await fs.readFile(tasksPath, 'utf8');
    expect(content).not.toContain(':FORK:');
    expect(content).toContain(':WORKTREE: new');
  });

  it('manages existing dispatch properties with preview-hash commit', async () => {
    const preview = await runCLI(
      [
        'task',
        'property',
        'set',
        `id:${TRAIN_ID}`,
        '--change',
        'prop-demo',
        '--input',
        '{"files":"src/a.ts,src/b.ts","resources":"gpu","driver":"orca","role":"coder","effort":"high","priority":"high"}',
        '--preview',
        '--json',
      ],
      { cwd: root }
    );
    expect(preview.exitCode, preview.stderr).toBe(0);
    const previewJson = JSON.parse(preview.stdout) as {
      applied: boolean;
      previewHash: string;
      diff: string;
    };
    expect(previewJson.applied).toBe(false);
    expect(previewJson.diff).toContain(':FILES: src/a.ts,src/b.ts');
    expect(previewJson.diff).toContain(':PRIORITY: high');

    const commit = await runCLI(
      [
        'task',
        'property',
        'set',
        `id:${TRAIN_ID}`,
        '--change',
        'prop-demo',
        '--input',
        '{"files":"src/a.ts,src/b.ts","resources":"gpu","driver":"orca","role":"coder","effort":"high","priority":"high"}',
        '--preview-hash',
        previewJson.previewHash,
        '--json',
      ],
      { cwd: root }
    );
    expect(commit.exitCode, commit.stderr).toBe(0);

    const listed = await runCLI(
      ['task', 'property', 'list', 'train-model', '--change', 'prop-demo', '--json'],
      { cwd: root }
    );
    expect(listed.exitCode, listed.stderr).toBe(0);
    expect((JSON.parse(listed.stdout) as { properties: Record<string, string> }).properties).toEqual({
      files: 'src/a.ts,src/b.ts',
      resources: 'gpu',
      driver: 'orca',
      role: 'coder',
      effort: 'high',
      priority: 'high',
    });

    const unsetAbsent = await runCLI(
      ['task', 'property', 'unset', 'train-model', 'to', '--change', 'prop-demo', '--json'],
      { cwd: root }
    );
    expect(unsetAbsent.exitCode, unsetAbsent.stderr).toBe(0);
    expect((JSON.parse(unsetAbsent.stdout) as { changed: boolean }).changed).toBe(false);
  });

  it('rejects mutually exclusive fork/to, protected fields, invalid inputs, and non-leaf targets without modifying tasks.org', async () => {
    const initial = await fs.readFile(tasksPath, 'utf8');

    const invalidCases: Array<{ args: string[]; expectedError: string }> = [
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"fork":"a","to":"b"}', '--json'],
        expectedError: 'conflicting_task_properties',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{bad json', '--json'],
        expectedError: 'invalid_property_input',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '["fork"]', '--json'],
        expectedError: 'invalid_property_input',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{}', '--json'],
        expectedError: 'missing_property_values',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"fork":""}', '--json'],
        expectedError: 'invalid_task_property_value',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"fork":123}', '--json'],
        expectedError: 'invalid_task_property_value',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"priority":"urgent"}', '--json'],
        expectedError: 'invalid_priority',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"role":"a,b"}', '--json'],
        expectedError: 'invalid_task_property_value',
      },
      {
        args: ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"unknownKey":"x"}', '--json'],
        expectedError: 'unknown_task_property',
      },
      {
        args: ['task', 'property', 'set', 'training-group', '--change', 'prop-demo', '--input', '{"fork":"blue-fox"}', '--json'],
        expectedError: 'invalid_task_property_target',
      },
      {
        args: ['task', 'property', 'unset', 'train-model', 'id', '--change', 'prop-demo', '--json'],
        expectedError: 'protected_task_property',
      },
      {
        args: ['task', 'property', 'unset', 'train-model', 'unknownKey', '--change', 'prop-demo', '--json'],
        expectedError: 'unknown_task_property',
      },
    ];

    for (const protectedKey of ['id', 'handle', 'state', 'dependsOn', 'depends_on', 'tags', 'round', 'confirm']) {
      invalidCases.push({
        args: [
          'task',
          'property',
          'set',
          'train-model',
          '--change',
          'prop-demo',
          '--input',
          JSON.stringify({ [protectedKey]: 'blocked' }),
          '--json',
        ],
        expectedError: 'protected_task_property',
      });
    }

    for (const testCase of invalidCases) {
      const res = await runCLI(testCase.args, { cwd: root });
      expect(res.exitCode, `Expected failure for ${testCase.args.join(' ')}`).not.toBe(0);
      expect(`${res.stdout}\n${res.stderr}`).toContain(testCase.expectedError);
      expect(await fs.readFile(tasksPath, 'utf8')).toBe(initial);
    }

    const setFork = await runCLI(
      ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"fork":"blue-fox"}', '--json'],
      { cwd: root }
    );
    expect(setFork.exitCode, setFork.stderr).toBe(0);
    const afterFork = await fs.readFile(tasksPath, 'utf8');

    const mergeTo = await runCLI(
      ['task', 'property', 'set', 'train-model', '--change', 'prop-demo', '--input', '{"to":"red-owl"}', '--json'],
      { cwd: root }
    );
    expect(mergeTo.exitCode).not.toBe(0);
    expect(`${mergeTo.stdout}\n${mergeTo.stderr}`).toContain('conflicting_task_properties');
    expect(await fs.readFile(tasksPath, 'utf8')).toBe(afterFork);
  }, 30_000);
});
