import { describe, expect, it } from 'vitest';
import {
  checkCrossMachineCalls,
  checkStateMachineModel,
  extractCrossMachineCalls,
  parseStateMachineModel,
} from '../../../src/core/model/index.js';

const NODE_UUID = '11111111-1111-4111-8111-111111111111';
const AGENT_UUID = '22222222-2222-4222-8222-222222222222';
const OTHER_UUID = '33333333-3333-4333-8333-333333333333';

const AGENT_FSM = [
  '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
  `%% id: ${AGENT_UUID}`,
  'stateDiagram-v2',
  '  [*] --> Running',
  '  Running --> Ended : HeadEnded',
  '  Ended --> [*]',
  '',
].join('\n');

const NODE_FSM_WITH_CALL = [
  '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
  `%% id: ${NODE_UUID}`,
  `%% ref: agent=${AGENT_UUID}`,
  'stateDiagram-v2',
  '  [*] --> Active',
  '  Active --> Done : VerificationPassed / agent.HeadEnded',
  '  Done --> [*]',
  '',
].join('\n');

describe('FSM header bindings and cross-machine event calls', () => {
  it('parses valid %% id: and %% ref: headers and accepts resolved cross-machine calls', () => {
    const agent = checkStateMachineModel(AGENT_FSM, { filePath: 'fsms/agent.mmd' });
    const node = checkStateMachineModel(NODE_FSM_WITH_CALL, { filePath: 'fsms/node.mmd' });
    expect(agent.valid).toBe(true);
    expect(node.valid).toBe(true);
    expect(agent.model.metadata.id).toBe(AGENT_UUID);
    expect(node.model.metadata.refs).toEqual([{ slug: 'agent', id: AGENT_UUID, line: 3 }]);
    expect(extractCrossMachineCalls(node.model)).toEqual([
      {
        sourceSlug: 'node',
        targetSlug: 'agent',
        event: 'HeadEnded',
        line: 6,
        filePath: 'fsms/node.mmd',
      },
    ]);
    expect(checkCrossMachineCalls([agent.model, node.model])).toEqual([]);
  });

  it('rejects unknown target machines and undeclared target events with source line numbers', () => {
    const agent = parseStateMachineModel(AGENT_FSM, { filePath: 'fsms/agent.mmd' }).model;
    const unknownTarget = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        `%% id: ${NODE_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Active',
        '  Active --> Done : Complete / missing.Stop',
        '  Done --> [*]',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    ).model;
    expect(checkCrossMachineCalls([agent, unknownTarget])).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: 'fsms/node.mmd',
        line: 5,
        message: expect.stringContaining('unknown target FSM "missing"'),
      }),
    ]);

    const undeclaredEvent = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        `%% id: ${NODE_UUID}`,
        `%% ref: agent=${AGENT_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Active',
        '  Active --> Done : Complete / agent.NoSuchEvent',
        '  Done --> [*]',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    ).model;
    expect(checkCrossMachineCalls([agent, undeclaredEvent])).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: 'fsms/node.mmd',
        line: 6,
        message: expect.stringContaining('undeclared event "NoSuchEvent" on FSM "agent"'),
      }),
    ]);
  });

  it('reports missing or conflicting %% ref: bindings read-only without guessing', () => {
    const agent = parseStateMachineModel(AGENT_FSM, { filePath: 'fsms/agent.mmd' }).model;
    const missingBinding = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        `%% id: ${NODE_UUID}`,
        `%% ref: other=${OTHER_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Active',
        '  Active --> Done : Complete / agent.HeadEnded',
        '  Done --> [*]',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    ).model;
    expect(checkCrossMachineCalls([agent, missingBinding])).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: 'fsms/node.mmd',
        line: 6,
        message: expect.stringContaining('Missing "%% ref: agent=<uuid>" binding'),
      }),
    ]);

    const uuidMismatch = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        `%% id: ${NODE_UUID}`,
        `%% ref: agent=${OTHER_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Active',
        '  Active --> Done : Complete / agent.HeadEnded',
        '  Done --> [*]',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    ).model;
    expect(checkCrossMachineCalls([agent, uuidMismatch])).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        path: 'fsms/node.mmd',
        line: 3,
        message: expect.stringContaining(`declares UUID "${AGENT_UUID}"`),
      }),
    ]);

    const conflictingRefs = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        `%% id: ${NODE_UUID}`,
        `%% ref: agent=${AGENT_UUID}`,
        `%% ref: agent=${OTHER_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Active',
        '  Active --> [*]',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    );
    expect(conflictingRefs.issues).toEqual([
      expect.objectContaining({
        level: 'ERROR',
        line: 4,
        message: expect.stringContaining('Conflicting "%% ref:" bindings for "agent"'),
      }),
    ]);
  });

  it('rejects malformed or misplaced %% id: and %% ref: directives', () => {
    const duplicateId = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        `%% id: ${NODE_UUID}`,
        `%% id: ${AGENT_UUID}`,
        'stateDiagram-v2',
        '  [*] --> Active',
        '  Active --> [*]',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    );
    expect(duplicateId.issues).toEqual([
      expect.objectContaining({ level: 'ERROR', line: 3, message: expect.stringContaining('Duplicate "%% id:"') }),
    ]);

    const afterHeader = parseStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        'stateDiagram-v2',
        `  %% id: ${NODE_UUID}`,
        `  %% ref: agent=${AGENT_UUID}`,
        '  [*] --> Active',
        '  Active --> [*]',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    );
    expect(afterHeader.issues).toEqual([
      expect.objectContaining({ level: 'ERROR', line: 3, message: expect.stringContaining('before "stateDiagram-v2"') }),
      expect.objectContaining({ level: 'ERROR', line: 4, message: expect.stringContaining('before "stateDiagram-v2"') }),
    ]);
  });

  it('allows persistent cycles without masking terminating unreachability or persistent deadlock', () => {
    const persistent = checkStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=barrier lifecycle=persistent',
        'stateDiagram-v2',
        '  [*] --> Clear',
        '  Clear --> Set : arm',
        '  Set --> Clear : release',
      ].join('\n'),
      { filePath: 'fsms/barrier.mmd' }
    );
    expect(persistent.valid).toBe(true);

    const deadlockedPersistent = checkStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=barrier lifecycle=persistent',
        'stateDiagram-v2',
        '  [*] --> Clear',
        '  Clear --> Set : arm',
      ].join('\n'),
      { filePath: 'fsms/barrier.mmd' }
    );
    expect(deadlockedPersistent.valid).toBe(false);
    expect(deadlockedPersistent.issues.some((issue) => /Deadlock/.test(issue.message))).toBe(true);

    const nonTerminating = checkStateMachineModel(
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        'stateDiagram-v2',
        '  [*] --> Waiting',
        '  Waiting --> Retrying : fail',
        '  Retrying --> Waiting : retry',
      ].join('\n'),
      { filePath: 'fsms/node.mmd' }
    );
    expect(nonTerminating.valid).toBe(false);
    expect(nonTerminating.issues.some((issue) => /Non-terminating state/.test(issue.message))).toBe(true);
  });
});
