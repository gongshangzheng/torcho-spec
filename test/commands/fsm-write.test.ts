import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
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

  it('resolves cross-machine calls only against published global FSMs and maintains shared %% ref: bindings', async () => {
    const agentUuid = '22222222-2222-4222-8222-222222222222';
    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'agent.mmd'),
      [
        '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
        `%% id: ${agentUuid}`,
        'stateDiagram-v2',
        '    [*] --> Running',
        '    Running --> Ended : PublishedEvent',
        '    Ended --> [*]',
        '',
      ].join('\n')
    );

    // Unpublished event declared in change-a AND change-b must not satisfy cross-machine calls.
    const unpublishedDraft = [
      '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
      `%% id: ${agentUuid}`,
      'stateDiagram-v2',
      '    [*] --> Running',
      '    Running --> Busy : Start',
      '    Busy --> Ended : HeadEnded',
      '    Ended --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(path.join(changeDir, 'fsms', 'agent.mmd'), unpublishedDraft);
    await fs.writeFile(path.join(otherDir, 'fsms', 'agent.mmd'), unpublishedDraft);

    const nodeCreated = await runCLI(
      ['fsm', 'create', 'node', '--change', 'change-b', '--lifecycle', 'terminating', '--json'],
      { cwd }
    );
    expect(nodeCreated.exitCode, nodeCreated.stdout + nodeCreated.stderr).toBe(0);
    const nodeId = JSON.parse(nodeCreated.stdout).id as string;
    expect(nodeId).toMatch(/^[0-9a-f-]{36}$/);

    // Rejects calling unpublished event HeadEnded in change-b even though both active changes declare it.
    const rejectUnpublished = await runCLI(
      [
        'fsm',
        'edit',
        'node',
        '--change',
        'change-b',
        '--body',
        'stateDiagram-v2\n    [*] --> Active\n    Active --> [*] : Finish / agent.HeadEnded',
        '--json',
      ],
      { cwd }
    );
    expect(rejectUnpublished.exitCode).toBe(1);
    expect(JSON.parse(rejectUnpublished.stdout).status[0].code).toBe('invalid_fsm_cross_call');

    // Rejects tool-maintained %% id: and %% ref: lines in --body.
    const rejectManagedHeader = await runCLI(
      [
        'fsm',
        'edit',
        'node',
        '--change',
        'change-b',
        '--body',
        `%% ref: agent=${agentUuid}\nstateDiagram-v2\n    [*] --> Active\n    Active --> [*] : Finish`,
        '--json',
      ],
      { cwd }
    );
    expect(rejectManagedHeader.exitCode).toBe(1);
    expect(JSON.parse(rejectManagedHeader.stdout).status[0].code).toBe('invalid_fsm_body');

    // Two calls to published agent.PublishedEvent keep one %% ref: binding and preserve node UUID.
    const twoCallsBody = [
      'stateDiagram-v2',
      '    [*] --> Active',
      '    Active --> Check : Pass / agent.PublishedEvent',
      '    Check --> [*] : Close / agent.PublishedEvent',
    ].join('\n');
    const twoCallsPrompt = await runCLI(
      ['fsm', 'edit', 'node', '--change', 'change-b', '--body', twoCallsBody, '--json'],
      { cwd }
    );
    expect(twoCallsPrompt.exitCode).toBe(1);
    expect(JSON.parse(twoCallsPrompt.stdout).status[0].code).toBe('fsm_confirmation_required');
    const twoCalls = await runCLI(
      ['fsm', 'edit', 'node', '--change', 'change-b', '--body', twoCallsBody, '--force', '--json'],
      { cwd }
    );
    expect(twoCalls.exitCode, twoCalls.stdout + twoCalls.stderr).toBe(0);
    const nodePath = path.join(otherDir, 'fsms', 'node.mmd');
    const afterTwo = await fs.readFile(nodePath, 'utf-8');
    expect(afterTwo).toContain(`%% id: ${nodeId}`);
    expect(afterTwo.match(new RegExp(`%% ref: agent=${agentUuid}`, 'g'))).toHaveLength(1);

    // Dropping one call keeps the single %% ref:; dropping the last removes it.
    const oneCall = await runCLI(
      [
        'fsm',
        'edit',
        'node',
        '--change',
        'change-b',
        '--body',
        [
          'stateDiagram-v2',
          '    [*] --> Active',
          '    Active --> Check : Pass / agent.PublishedEvent',
          '    Check --> [*] : Close',
        ].join('\n'),
        '--json',
      ],
      { cwd }
    );
    expect(oneCall.exitCode, oneCall.stdout + oneCall.stderr).toBe(0);
    expect(await fs.readFile(nodePath, 'utf-8')).toContain(`%% ref: agent=${agentUuid}`);

    const zeroCallsBody = 'stateDiagram-v2\n    [*] --> Active\n    Active --> [*] : Close';
    const zeroCallsPrompt = await runCLI(
      ['fsm', 'edit', 'node', '--change', 'change-b', '--body', zeroCallsBody, '--json'],
      { cwd }
    );
    expect(zeroCallsPrompt.exitCode).toBe(1);
    expect(JSON.parse(zeroCallsPrompt.stdout).status[0].code).toBe('fsm_confirmation_required');
    const zeroCalls = await runCLI(
      ['fsm', 'edit', 'node', '--change', 'change-b', '--body', zeroCallsBody, '--force', '--json'],
      { cwd }
    );
    expect(zeroCalls.exitCode, zeroCalls.stdout + zeroCalls.stderr).toBe(0);
    const afterZero = await fs.readFile(nodePath, 'utf-8');
    expect(afterZero).toContain(`%% id: ${nodeId}`);
    expect(afterZero).not.toContain('%% ref:');
  });

  it('preserves UUID on rename, updates same-change bound callers, defers cross-change callers, and rejects identity conflicts', async () => {
    const workerCreated = await runCLI(
      ['fsm', 'create', 'worker', '--change', 'change-a', '--lifecycle', 'terminating', '--body', VALID_BODY, '--json'],
      { cwd }
    );
    expect(workerCreated.exitCode, workerCreated.stdout + workerCreated.stderr).toBe(0);
    const workerId = JSON.parse(workerCreated.stdout).id as string;

    // Local caller bound to workerId inside change-a.
    const localCallerPath = path.join(changeDir, 'fsms', 'supervisor.mmd');
    await fs.writeFile(
      localCallerPath,
      [
        '%% tspec-fsm: mode=full slug=supervisor lifecycle=terminating',
        '%% id: 44444444-4444-4444-8444-444444444444',
        `%% ref: worker=${workerId}`,
        'stateDiagram-v2',
        '    [*] --> Watching',
        '    Watching --> [*] : Done / worker.stop',
        '',
      ].join('\n')
    );

    // External caller inside change-b must remain untouched (deferred update).
    const externalCallerPath = path.join(otherDir, 'fsms', 'external.mmd');
    const externalBefore = [
      '%% tspec-fsm: mode=full slug=external lifecycle=terminating',
      '%% id: 55555555-5555-4555-8555-555555555555',
      `%% ref: worker=${workerId}`,
      'stateDiagram-v2',
      '    [*] --> Waiting',
      '    Waiting --> [*] : Done / worker.stop',
      '',
    ].join('\n');
    await fs.writeFile(externalCallerPath, externalBefore);

    // Global baseline target with a different UUID blocks rename.
    await fs.writeFile(
      path.join(cwd, 'tspec', 'fsms', 'occupied.mmd'),
      [
        '%% tspec-fsm: mode=full slug=occupied lifecycle=terminating',
        '%% id: 99999999-9999-4999-8999-999999999999',
        VALID_BODY,
        '',
      ].join('\n')
    );
    const conflict = await runCLI(
      ['fsm', 'rename', 'worker', 'occupied', '--change', 'change-a', '--json'],
      { cwd }
    );
    expect(conflict.exitCode).toBe(1);
    expect(JSON.parse(conflict.stdout).status[0].code).toBe('fsm_identity_conflict');
    await expect(fs.access(path.join(changeDir, 'fsms', 'worker.mmd'))).resolves.toBeUndefined();

    // Valid rename preserves UUID, updates local bound caller, and leaves change-b untouched.
    const renamed = await runCLI(
      ['fsm', 'rename', 'worker', 'subworker', '--change', 'change-a', '--json'],
      { cwd }
    );
    expect(renamed.exitCode, renamed.stdout + renamed.stderr).toBe(0);
    const payload = JSON.parse(renamed.stdout) as {
      id: string;
      updatedLocalCallers: string[];
      references: Array<{ source: string; change?: string; path: string }>;
    };
    expect(payload.id).toBe(workerId);
    expect(payload.updatedLocalCallers).toEqual(['changes/change-a/fsms/supervisor.mmd']);
    expect(payload.references).toEqual([
      expect.objectContaining({ source: 'change', change: 'change-b', path: 'fsms/external.mmd' }),
    ]);

    const renamedBody = await fs.readFile(path.join(changeDir, 'fsms', 'subworker.mmd'), 'utf-8');
    expect(renamedBody).toContain('slug=subworker');
    expect(renamedBody).toContain(`%% id: ${workerId}`);

    const localAfter = await fs.readFile(localCallerPath, 'utf-8');
    expect(localAfter).toContain(`%% ref: subworker=${workerId}`);
    expect(localAfter).toContain('subworker.stop');
    expect(await fs.readFile(externalCallerPath, 'utf-8')).toBe(externalBefore);
  });

  it('rejects first --force remove, invalidates stale confirmations when callers change, and allows empty-impact retry', async () => {
    await runCLI(
      ['fsm', 'create', 'fresh', '--change', 'change-a', '--lifecycle', 'terminating', '--body', VALID_BODY, '--json'],
      { cwd }
    );
    const freshPath = path.join(changeDir, 'fsms', 'fresh.mmd');
    const freshHashBefore = createHash('sha256').update(await fs.readFile(freshPath)).digest('hex');

    const firstForceEmpty = await runCLI(
      ['fsm', 'remove', 'fresh', '--change', 'change-a', '--force', '--json'],
      { cwd }
    );
    expect(firstForceEmpty.exitCode).toBe(1);
    const firstPayload = JSON.parse(firstForceEmpty.stdout) as {
      status: Array<{ code: string }>;
      references: unknown[];
    };
    expect(firstPayload.status[0].code).toBe('fsm_confirmation_required');
    expect(firstPayload.references).toEqual([]);
    expect(createHash('sha256').update(await fs.readFile(freshPath)).digest('hex')).toBe(freshHashBefore);

    const retryEmpty = await runCLI(
      ['fsm', 'remove', 'fresh', '--change', 'change-a', '--force', '--json'],
      { cwd }
    );
    expect(retryEmpty.exitCode, retryEmpty.stdout + retryEmpty.stderr).toBe(0);
    await expect(fs.access(freshPath)).rejects.toMatchObject({ code: 'ENOENT' });

    await runCLI(
      ['fsm', 'create', 'target', '--change', 'change-a', '--lifecycle', 'terminating', '--body', VALID_BODY, '--json'],
      { cwd }
    );
    const targetPath = path.join(changeDir, 'fsms', 'target.mmd');
    const targetHashBefore = createHash('sha256').update(await fs.readFile(targetPath)).digest('hex');
    const caller1Path = path.join(otherDir, 'fsms', 'caller-1.mmd');
    const caller1Content = [
      '%% tspec-fsm: mode=full slug=caller-1 lifecycle=terminating',
      'stateDiagram-v2',
      '    [*] --> Ready : init / target.stop',
      '    Ready --> [*] : done',
    ].join('\n');
    await fs.writeFile(caller1Path, caller1Content);
    const caller1HashBefore = createHash('sha256').update(caller1Content).digest('hex');

    const firstForceRef = await runCLI(
      ['fsm', 'remove', 'target', '--change', 'change-a', '--force', '--json'],
      { cwd }
    );
    expect(firstForceRef.exitCode).toBe(1);
    expect(JSON.parse(firstForceRef.stdout).references).toHaveLength(1);
    expect(createHash('sha256').update(await fs.readFile(targetPath)).digest('hex')).toBe(targetHashBefore);

    const caller2Path = path.join(otherDir, 'fsms', 'caller-2.mmd');
    const caller2Content = [
      '%% tspec-fsm: mode=full slug=caller-2 lifecycle=terminating',
      'stateDiagram-v2',
      '    [*] --> Ready : init / target.stop',
      '    Ready --> [*] : done',
    ].join('\n');
    await fs.writeFile(caller2Path, caller2Content);
    const caller2HashBefore = createHash('sha256').update(caller2Content).digest('hex');
    const staleForce = await runCLI(
      ['fsm', 'remove', 'target', '--change', 'change-a', '--force', '--json'],
      { cwd }
    );
    expect(staleForce.exitCode).toBe(1);
    expect(JSON.parse(staleForce.stdout).references).toHaveLength(2);
    expect(createHash('sha256').update(await fs.readFile(targetPath)).digest('hex')).toBe(targetHashBefore);

    const nonForceRetry = await runCLI(
      ['fsm', 'remove', 'target', '--change', 'change-a', '--json'],
      { cwd }
    );
    expect(nonForceRetry.exitCode).toBe(1);
    expect(createHash('sha256').update(await fs.readFile(targetPath)).digest('hex')).toBe(targetHashBefore);

    const finalForce = await runCLI(
      ['fsm', 'remove', 'target', '--change', 'change-a', '--force', '--json'],
      { cwd }
    );
    expect(finalForce.exitCode, finalForce.stdout + finalForce.stderr).toBe(0);
    await expect(fs.access(targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(createHash('sha256').update(await fs.readFile(caller1Path)).digest('hex')).toBe(caller1HashBefore);
    expect(createHash('sha256').update(await fs.readFile(caller2Path)).digest('hex')).toBe(caller2HashBefore);
  });

  it('skips delete confirmation when removing one branch of a shared event and triggers it on state deletion', async () => {
    const multiBranch = [
      'stateDiagram-v2',
      '    state "Idle" as Idle',
      '    state "Busy" as Busy',
      '    state "Done" as Done',
      '    [*] --> Idle : begin',
      '    Idle --> Busy : work',
      '    Busy --> Done : finish',
      '    Idle --> Done : finish',
      '    Done --> [*] : close',
    ].join('\n');
    await runCLI(
      ['fsm', 'create', 'multi', '--change', 'change-a', '--lifecycle', 'terminating', '--body', multiBranch, '--json'],
      { cwd }
    );

    const dropOneBranch = [
      'stateDiagram-v2',
      '    state "Idle" as Idle',
      '    state "Busy" as Busy',
      '    state "Done" as Done',
      '    [*] --> Idle : begin',
      '    Idle --> Busy : work',
      '    Busy --> Done : finish',
      '    Done --> [*] : close',
    ].join('\n');
    const branchEdit = await runCLI(
      ['fsm', 'edit', 'multi', '--change', 'change-a', '--body', dropOneBranch, '--json'],
      { cwd }
    );
    expect(branchEdit.exitCode, branchEdit.stdout + branchEdit.stderr).toBe(0);
    expect(JSON.parse(branchEdit.stdout).removedEvents).toEqual([]);

    const dropState = [
      'stateDiagram-v2',
      '    state "Idle" as Idle',
      '    state "Done" as Done',
      '    [*] --> Idle : begin',
      '    Idle --> Done : finish',
      '    Done --> [*] : close',
    ].join('\n');
    const stateRefused = await runCLI(
      ['fsm', 'edit', 'multi', '--change', 'change-a', '--body', dropState, '--force', '--json'],
      { cwd }
    );
    expect(stateRefused.exitCode).toBe(1);
    expect(JSON.parse(stateRefused.stdout).status[0].code).toBe('fsm_confirmation_required');

    const stateConfirmed = await runCLI(
      ['fsm', 'edit', 'multi', '--change', 'change-a', '--body', dropState, '--force', '--json'],
      { cwd }
    );
    expect(stateConfirmed.exitCode, stateConfirmed.stdout + stateConfirmed.stderr).toBe(0);
    expect(JSON.parse(stateConfirmed.stdout).removedStates).toEqual(['Busy']);
  });

  it('invalidates edit --force confirmation when removedEvents or source content changes and preserves file hash on rejection', async () => {
    await runCLI(
      ['fsm', 'create', 'guarded', '--change', 'change-a', '--lifecycle', 'terminating', '--body', VALID_BODY, '--json'],
      { cwd }
    );
    const guardedPath = path.join(changeDir, 'fsms', 'guarded.mmd');
    const hashBefore = createHash('sha256').update(await fs.readFile(guardedPath)).digest('hex');

    const dropOnlyStop = [
      'stateDiagram-v2',
      '    state "Idle" as Idle',
      '    state "Active" as Active',
      '    [*] --> Idle : begin',
      '    Idle --> Active : activate',
      '    Active --> [*] : halt',
    ].join('\n');
    const dropActivateAndStop = [
      'stateDiagram-v2',
      '    state "Idle" as Idle',
      '    [*] --> Idle : begin',
      '    Idle --> [*] : halt',
    ].join('\n');

    const firstForceA = await runCLI(
      ['fsm', 'edit', 'guarded', '--change', 'change-a', '--body', dropOnlyStop, '--force', '--json'],
      { cwd }
    );
    expect(firstForceA.exitCode).toBe(1);
    expect(JSON.parse(firstForceA.stdout).status[0].code).toBe('fsm_confirmation_required');
    expect(createHash('sha256').update(await fs.readFile(guardedPath)).digest('hex')).toBe(hashBefore);

    const changedRemovalSet = await runCLI(
      ['fsm', 'edit', 'guarded', '--change', 'change-a', '--body', dropActivateAndStop, '--force', '--json'],
      { cwd }
    );
    expect(changedRemovalSet.exitCode).toBe(1);
    expect(JSON.parse(changedRemovalSet.stdout).status[0].code).toBe('fsm_confirmation_required');
    expect(createHash('sha256').update(await fs.readFile(guardedPath)).digest('hex')).toBe(hashBefore);

    const updatedSource = (await fs.readFile(guardedPath, 'utf-8')).replace('Idle --> Active : activate', 'Idle --> Active : beginWork');
    await fs.writeFile(guardedPath, updatedSource, 'utf-8');
    const updatedSourceHash = createHash('sha256').update(updatedSource).digest('hex');

    const staleSourceForce = await runCLI(
      ['fsm', 'edit', 'guarded', '--change', 'change-a', '--body', dropActivateAndStop, '--force', '--json'],
      { cwd }
    );
    expect(staleSourceForce.exitCode).toBe(1);
    expect(JSON.parse(staleSourceForce.stdout).status[0].code).toBe('fsm_confirmation_required');
    expect(createHash('sha256').update(await fs.readFile(guardedPath)).digest('hex')).toBe(updatedSourceHash);

    const confirmedRetry = await runCLI(
      ['fsm', 'edit', 'guarded', '--change', 'change-a', '--body', dropActivateAndStop, '--force', '--json'],
      { cwd }
    );
    expect(confirmedRetry.exitCode, confirmedRetry.stdout + confirmedRetry.stderr).toBe(0);
    expect(JSON.parse(confirmedRetry.stdout).removedEvents).toEqual(['beginWork', 'stop']);
    expect(createHash('sha256').update(await fs.readFile(guardedPath)).digest('hex')).not.toBe(updatedSourceHash);
  });
});
