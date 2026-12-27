import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFsmPromotionTransaction,
  planFsmPromotions,
} from '../../../src/core/models-apply.js';

const AGENT_UUID = '22222222-2222-4222-8222-222222222222';
const NODE_UUID = '11111111-1111-4111-8111-111111111111';
const OTHER_UUID = '99999999-9999-4999-8999-999999999999';

describe('archive-time FSM UUID rename publication and deferred rewrites', () => {
  let root: string;
  let fsmsDir: string;
  let changeA: string;
  let changeB: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-fsm-rename-archive-'));
    fsmsDir = path.join(root, 'tspec', 'fsms');
    changeA = path.join(root, 'tspec', 'changes', 'change-a');
    changeB = path.join(root, 'tspec', 'changes', 'change-b');
    await fs.mkdir(fsmsDir, { recursive: true });
    await fs.mkdir(path.join(changeA, 'fsms'), { recursive: true });
    await fs.mkdir(path.join(changeB, 'fsms'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('publishes UUID rename, rewrites global peers, supports rollback, and defers active caller rewrites until caller promotion', async () => {
    const oldAgent = [
      '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
      `%% id: ${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Running',
      '  Running --> Ended : HeadEnded',
      '  Ended --> [*]',
      '',
    ].join('\n');
    const globalNode = [
      '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
      `%% id: ${NODE_UUID}`,
      `%% ref: agent=${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Active',
      '  Active --> Done : Finish / agent.HeadEnded',
      '  Done --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(path.join(fsmsDir, 'agent.mmd'), oldAgent);
    await fs.writeFile(path.join(fsmsDir, 'node.mmd'), globalNode);

    const renamedAgent = oldAgent.replace('slug=agent', 'slug=subagent');
    await fs.writeFile(path.join(changeA, 'fsms', 'subagent.mmd'), renamedAgent);

    const changeBCallerPath = path.join(changeB, 'fsms', 'watcher.mmd');
    const changeBCaller = [
      '%% tspec-fsm: mode=full slug=watcher lifecycle=terminating',
      '%% id: 33333333-3333-4333-8333-333333333333',
      `%% ref: agent=${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Idle',
      '  Idle --> Done : Done / agent.HeadEnded',
      '  Done --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(changeBCallerPath, changeBCaller);

    const plans = await planFsmPromotions(changeA, fsmsDir, { openspecDir: path.join(root, 'tspec') });
    expect(plans).toHaveLength(1);
    expect(plans[0].renamedFromSlug).toBe('agent');

    const tx = createFsmPromotionTransaction(plans[0], { openspecDir: path.join(root, 'tspec') });
    await tx.apply();

    await expect(fs.access(path.join(fsmsDir, 'agent.mmd'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(fsmsDir, 'subagent.mmd'), 'utf-8')).toBe(renamedAgent);
    const globalNodeAfter = await fs.readFile(path.join(fsmsDir, 'node.mmd'), 'utf-8');
    expect(globalNodeAfter).toContain(`%% ref: subagent=${AGENT_UUID}`);
    expect(globalNodeAfter).toContain('subagent.HeadEnded');
    expect(await fs.readFile(changeBCallerPath, 'utf-8')).toBe(changeBCaller);

    await tx.rollback();
    expect(await fs.readFile(path.join(fsmsDir, 'agent.mmd'), 'utf-8')).toBe(oldAgent);
    expect(await fs.readFile(path.join(fsmsDir, 'node.mmd'), 'utf-8')).toBe(globalNode);
    await expect(fs.access(path.join(fsmsDir, 'subagent.mmd'))).rejects.toMatchObject({ code: 'ENOENT' });

    await tx.apply();
    const bPlans = await planFsmPromotions(changeB, fsmsDir, { openspecDir: path.join(root, 'tspec') });
    const bTx = createFsmPromotionTransaction(bPlans[0], { openspecDir: path.join(root, 'tspec') });
    await bTx.apply();
    const promotedWatcher = await fs.readFile(path.join(fsmsDir, 'watcher.mmd'), 'utf-8');
    expect(promotedWatcher).toContain(`%% ref: subagent=${AGENT_UUID}`);
    expect(promotedWatcher).toContain('subagent.HeadEnded');
    expect(promotedWatcher).not.toMatch(/(?<![a-z0-9_-])agent\.HeadEnded/);
  });

  it('rejects promoting a renamed FSM when the target slug belongs to another UUID', async () => {
    await fs.writeFile(
      path.join(fsmsDir, 'occupied.mmd'),
      [
        '%% tspec-fsm: mode=full slug=occupied lifecycle=terminating',
        `%% id: ${OTHER_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Idle',
        '  Idle --> [*]',
        '',
      ].join('\n')
    );
    await fs.writeFile(
      path.join(changeA, 'fsms', 'occupied.mmd'),
      [
        '%% tspec-fsm: mode=full slug=occupied lifecycle=terminating',
        `%% id: ${AGENT_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Running',
        '  Running --> [*]',
        '',
      ].join('\n')
    );
    await expect(
      planFsmPromotions(changeA, fsmsDir, { openspecDir: path.join(root, 'tspec') })
    ).rejects.toThrow(/already belongs to UUID/);
  });

  it('rejects promoting an FSM that drops an event still called by an existing global peer', async () => {
    const oldAgent = [
      '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
      `%% id: ${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Running',
      '  Running --> Ended : HeadEnded',
      '  Ended --> [*]',
      '',
    ].join('\n');
    const globalNode = [
      '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
      `%% id: ${NODE_UUID}`,
      `%% ref: agent=${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Active',
      '  Active --> Done : Finish / agent.HeadEnded',
      '  Done --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(path.join(fsmsDir, 'agent.mmd'), oldAgent);
    await fs.writeFile(path.join(fsmsDir, 'node.mmd'), globalNode);

    const droppedEventAgent = oldAgent.replace('HeadEnded', 'Stopped');
    await fs.writeFile(path.join(changeA, 'fsms', 'agent.mmd'), droppedEventAgent);

    await expect(
      planFsmPromotions(changeA, fsmsDir, { openspecDir: path.join(root, 'tspec') })
    ).rejects.toThrow(/undeclared event "HeadEnded" on FSM "agent"/);
    expect(await fs.readFile(path.join(fsmsDir, 'agent.mmd'), 'utf-8')).toBe(oldAgent);
    expect(await fs.readFile(path.join(fsmsDir, 'node.mmd'), 'utf-8')).toBe(globalNode);
  });

  it('rejects promoting a renamed FSM that also drops an event still called by an existing global peer', async () => {
    const oldAgent = [
      '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
      `%% id: ${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Running',
      '  Running --> Ended : HeadEnded',
      '  Ended --> [*]',
      '',
    ].join('\n');
    const globalNode = [
      '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
      `%% id: ${NODE_UUID}`,
      `%% ref: agent=${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Active',
      '  Active --> Done : Finish / agent.HeadEnded',
      '  Done --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(path.join(fsmsDir, 'agent.mmd'), oldAgent);
    await fs.writeFile(path.join(fsmsDir, 'node.mmd'), globalNode);

    const renamedAndDropped = oldAgent
      .replace('slug=agent', 'slug=subagent')
      .replace('HeadEnded', 'Stopped');
    await fs.writeFile(path.join(changeA, 'fsms', 'subagent.mmd'), renamedAndDropped);

    await expect(
      planFsmPromotions(changeA, fsmsDir, { openspecDir: path.join(root, 'tspec') })
    ).rejects.toThrow(/undeclared event "HeadEnded" on FSM "subagent"/);
    expect(await fs.readFile(path.join(fsmsDir, 'agent.mmd'), 'utf-8')).toBe(oldAgent);
    expect(await fs.readFile(path.join(fsmsDir, 'node.mmd'), 'utf-8')).toBe(globalNode);
  });

  it('fails cleanly when the exclusive FSM promotion lock is already held and removes the lock on success', async () => {
    const oldAgent = [
      '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
      `%% id: ${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Running',
      '  Running --> Ended : HeadEnded',
      '  Ended --> [*]',
      '',
    ].join('\n');
    const nextAgent = oldAgent.replace(
      '  Running --> Ended : HeadEnded\n  Ended --> [*]',
      '  Running --> Done : HeadEnded\n  Done --> [*]'
    );
    await fs.writeFile(path.join(fsmsDir, 'agent.mmd'), oldAgent);
    await fs.writeFile(path.join(changeA, 'fsms', 'agent.mmd'), nextAgent);

    const plans = await planFsmPromotions(changeA, fsmsDir, { openspecDir: path.join(root, 'tspec') });
    const tx = createFsmPromotionTransaction(plans[0], { openspecDir: path.join(root, 'tspec') });
    const lockPath = path.join(root, 'tspec', '.fsm-promote.lock');
    await fs.writeFile(lockPath, '');

    await expect(tx.apply()).rejects.toThrow(/exclusive promotion lock is already held/);
    expect(await fs.readFile(path.join(fsmsDir, 'agent.mmd'), 'utf-8')).toBe(oldAgent);

    await fs.unlink(lockPath);
    await tx.apply();
    expect(await fs.readFile(path.join(fsmsDir, 'agent.mmd'), 'utf-8')).toBe(nextAgent);
    await expect(fs.access(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects promotion under the lock when a new global caller appears after planning', async () => {
    const oldAgent = [
      '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
      `%% id: ${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Running',
      '  Running --> Ended : HeadEnded',
      '  Ended --> [*]',
      '',
    ].join('\n');
    const droppedEventAgent = oldAgent.replace('HeadEnded', 'Stopped');
    await fs.writeFile(path.join(fsmsDir, 'agent.mmd'), oldAgent);
    await fs.writeFile(path.join(changeA, 'fsms', 'agent.mmd'), droppedEventAgent);

    const plans = await planFsmPromotions(changeA, fsmsDir, { openspecDir: path.join(root, 'tspec') });
    const tx = createFsmPromotionTransaction(plans[0], { openspecDir: path.join(root, 'tspec') });

    const lateCaller = [
      '%% tspec-fsm: mode=full slug=late-node lifecycle=terminating',
      `%% id: ${NODE_UUID}`,
      `%% ref: agent=${AGENT_UUID}`,
      'stateDiagram-v2',
      '  [*] --> Active',
      '  Active --> Done : Finish / agent.HeadEnded',
      '  Done --> [*]',
      '',
    ].join('\n');
    await fs.writeFile(path.join(fsmsDir, 'late-node.mmd'), lateCaller);

    await expect(tx.apply()).rejects.toThrow(/undeclared event "HeadEnded" on FSM "agent"/);
    expect(await fs.readFile(path.join(fsmsDir, 'agent.mmd'), 'utf-8')).toBe(oldAgent);
    const lockPath = path.join(root, 'tspec', '.fsm-promote.lock');
    await expect(fs.access(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
