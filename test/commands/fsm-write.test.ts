import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

vi.setConfig({ testTimeout: 30000 });

const VALID_BODY = [
  'stateDiagram-v2',
  '    state "Idle" as Idle',
  '    state "Active" as Active',
  '    [*] --> Idle : begin',
  '    Idle --> Active : activate',
  '    Active --> [*] : stop',
].join('\n');

describe('tspec fsm write CLI (create, edit, remove, rename)', () => {
  let cwd: string;
  let changeDir: string;
  let otherDir: string;

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-fsm-write-'));
    changeDir = path.join(cwd, 'tspec', 'changes', 'change-a');
    otherDir = path.join(cwd, 'tspec', 'changes', 'change-b');
    await fs.mkdir(path.join(cwd, 'tspec', 'fsms'), { recursive: true });
    await fs.mkdir(path.join(changeDir, 'fsms'), { recursive: true });
    await fs.mkdir(path.join(otherDir, 'fsms'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
    await fs.writeFile(path.join(otherDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
  });

  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('exposes create, edit, rename, and remove in fsm help with required --change', async () => {
    const domainHelp = await runCLI(['fsm', '--help'], { cwd });
    expect(domainHelp.exitCode).toBe(0);
    for (const verb of ['list', 'show', 'create', 'edit', 'rename', 'remove']) {
      expect(domainHelp.stdout).toMatch(new RegExp(`^  ${verb}(?:\\s|$)`, 'm'));
    }

    const createHelp = await runCLI(['fsm', 'create', '--help'], { cwd });
    expect(createHelp.stdout).toContain('--change <id>');
    expect(createHelp.stdout).toContain('terminating');
    expect(createHelp.stdout).toContain('persistent');

    const editHelp = await runCLI(['fsm', 'edit', '--help'], { cwd });
    expect(editHelp.stdout).toContain('--change <id>');
    expect(editHelp.stdout).toContain('--body <mermaid>');
    expect(editHelp.stdout).toContain('--force');
    expect(editHelp.stdout).toContain('stateDiagram-v2');

    const removeHelp = await runCLI(['fsm', 'remove', '--help'], { cwd });
    expect(removeHelp.stdout).toContain('--change <id>');
    expect(removeHelp.stdout).toContain('--force');

    const renameHelp = await runCLI(['fsm', 'rename', '--help'], { cwd });
    expect(renameHelp.stdout).toContain('--change <id>');
  });

  it('creates change-local FSMs, rejects missing context/invalid inputs, and keeps invalid bodies unwritten', async () => {
    const missingChange = await runCLI(['fsm', 'create', 'agent', '--lifecycle', 'terminating', '--json'], { cwd });
    expect(missingChange.exitCode).toBe(1);

    const badLifecycle = await runCLI(
      ['fsm', 'create', 'agent', '--change', 'change-a', '--lifecycle', 'forever', '--json'],
      { cwd }
    );
    expect(badLifecycle.exitCode).toBe(1);
    expect(JSON.parse(badLifecycle.stdout).status[0].code).toBe('invalid_fsm_lifecycle');

    const headerInBody = await runCLI(
      [
        'fsm',
        'create',
        'agent',
        '--change',
        'change-a',
        '--lifecycle',
        'terminating',
        '--body',
        `%% tspec-fsm: mode=full slug=agent lifecycle=terminating\n${VALID_BODY}`,
        '--json',
      ],
      { cwd }
    );
    expect(headerInBody.exitCode).toBe(1);
    expect(JSON.parse(headerInBody.stdout).status[0].code).toBe('invalid_fsm_body');

    const created = await runCLI(
      ['fsm', 'create', 'agent', '--change', 'change-a', '--lifecycle', 'terminating', '--json'],
      { cwd }
    );
    expect(created.exitCode, created.stdout + created.stderr).toBe(0);
    expect(JSON.parse(created.stdout)).toMatchObject({
      slug: 'agent',
      change: 'change-a',
      mode: 'full',
      lifecycle: 'terminating',
      published: false,
    });
    const content = await fs.readFile(path.join(changeDir, 'fsms', 'agent.mmd'), 'utf-8');
    expect(content.startsWith('%% tspec-fsm: mode=full slug=agent lifecycle=terminating\n')).toBe(true);

    const duplicate = await runCLI(
      ['fsm', 'create', 'agent', '--change', 'change-a', '--lifecycle', 'terminating', '--json'],
      { cwd }
    );
    expect(duplicate.exitCode).toBe(1);
    expect(JSON.parse(duplicate.stdout).status[0].code).toBe('fsm_exists');
  });

  it('edits full body atomically, rejects invalid models even with --force, and enforces reference confirmation', async () => {
    const createRes = await runCLI(
      ['fsm', 'create', 'agent', '--change', 'change-a', '--lifecycle', 'terminating', '--body', VALID_BODY, '--json'],
      { cwd }
    );
    expect(createRes.exitCode, createRes.stdout + createRes.stderr).toBe(0);

    const fsmPath = path.join(changeDir, 'fsms', 'agent.mmd');
    const beforeBytes = await fs.readFile(fsmPath);

    const invalidEdit = await runCLI(
      [
        'fsm',
        'edit',
        'agent',
        '--change',
        'change-a',
        '--body',
        'stateDiagram-v2\n    [*] --> Orphan\n',
        '--force',
        '--json',
      ],
      { cwd }
    );
    expect(invalidEdit.exitCode).toBe(1);
    expect(JSON.parse(invalidEdit.stdout).status[0].code).toBe('invalid_fsm_model');
    expect(await fs.readFile(fsmPath)).toEqual(beforeBytes);

    await fs.writeFile(
      path.join(otherDir, 'fsms', 'caller.mmd'),
      [
        '%% tspec-fsm: mode=full slug=caller lifecycle=terminating',
        'stateDiagram-v2',
        '    [*] --> Ready : init / agent.stop',
        '    Ready --> [*] : done',
        '',
      ].join('\n')
    );

    const dropReferencedEvent = [
      'stateDiagram-v2',
      '    state "Idle" as Idle',
      '    [*] --> Idle : begin',
      '    Idle --> [*] : halt',
    ].join('\n');

    const refused = await runCLI(
      ['fsm', 'edit', 'agent', '--change', 'change-a', '--body', dropReferencedEvent, '--json'],
      { cwd }
    );
    expect(refused.exitCode).toBe(1);
    const refusedPayload = JSON.parse(refused.stdout) as {
      status: Array<{ code: string; fix: string }>;
      references: Array<{ source: string; change?: string; path: string; line: number; content: string }>;
    };
    expect(refusedPayload.status[0].code).toBe('fsm_references_exist');
    expect(refusedPayload.status[0].fix).toContain('--force');
    expect(refusedPayload.references).toEqual([
      expect.objectContaining({
        source: 'change',
        change: 'change-b',
        path: 'fsms/caller.mmd',
        line: 3,
      }),
    ]);
    expect(await fs.readFile(fsmPath)).toEqual(beforeBytes);

    const forced = await runCLI(
      ['fsm', 'edit', 'agent', '--change', 'change-a', '--body', dropReferencedEvent, '--force', '--json'],
      { cwd }
    );
    expect(forced.exitCode, forced.stdout + forced.stderr).toBe(0);
    expect(JSON.parse(forced.stdout).removedEvents).toEqual(['activate', 'stop']);
  });

  it('renames only within the specified change and removes only with confirmation when referenced', async () => {
    await runCLI(
      ['fsm', 'create', 'agent', '--change', 'change-a', '--lifecycle', 'terminating', '--body', VALID_BODY, '--json'],
      { cwd }
    );
    const callerPath = path.join(otherDir, 'fsms', 'caller.mmd');
    const callerContent = [
      '%% tspec-fsm: mode=full slug=caller lifecycle=terminating',
      'stateDiagram-v2',
      '    [*] --> Ready : init / agent.stop',
      '    Ready --> [*] : done',
      '',
    ].join('\n');
    await fs.writeFile(callerPath, callerContent);

    const renamed = await runCLI(
      ['fsm', 'rename', 'agent', 'subagent', '--change', 'change-a', '--json'],
      { cwd }
    );
    expect(renamed.exitCode, renamed.stdout + renamed.stderr).toBe(0);
    const renamePayload = JSON.parse(renamed.stdout) as {
      oldSlug: string;
      newSlug: string;
      published: boolean;
      references: Array<{ source: string; change?: string; path: string; line: number }>;
    };
    expect(renamePayload.oldSlug).toBe('agent');
    expect(renamePayload.newSlug).toBe('subagent');
    expect(renamePayload.published).toBe(false);
    expect(renamePayload.references).toEqual([
      expect.objectContaining({ source: 'change', change: 'change-b', path: 'fsms/caller.mmd', line: 3 }),
    ]);
    expect(await fs.readFile(callerPath, 'utf-8')).toBe(callerContent);
    expect(await fs.readFile(path.join(changeDir, 'fsms', 'subagent.mmd'), 'utf-8')).toContain('slug=subagent');

    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'subagent.mmd'),
      `%% tspec-fsm: mode=full slug=subagent lifecycle=terminating\n${VALID_BODY}\n`
    );
    const removeRefused = await runCLI(['fsm', 'remove', 'subagent', '--change', 'change-a', '--json'], { cwd });
    expect(removeRefused.exitCode).toBe(1);
    expect(JSON.parse(removeRefused.stdout).references).toEqual([
      expect.objectContaining({ source: 'global', path: 'fsms/subagent.mmd', line: 1 }),
    ]);

    const removeForced = await runCLI(
      ['fsm', 'remove', 'subagent', '--change', 'change-a', '--force', '--json'],
      { cwd }
    );
    expect(removeForced.exitCode, removeForced.stdout + removeForced.stderr).toBe(0);
    expect(JSON.parse(removeForced.stdout)).toMatchObject({ slug: 'subagent', removed: true, published: false });
    await expect(fs.access(path.join(changeDir, 'fsms', 'subagent.mmd'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(path.join(cwd, 'tspec', 'fsms', 'subagent.mmd'))).resolves.toBeUndefined();
  });
});
