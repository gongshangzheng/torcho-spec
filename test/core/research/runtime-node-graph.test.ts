import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RESEARCH_TYP_TODO_VALUE } from '../../../src/core/research/org-entity-model.js';
import {
  parseReasoningDocument,
  validateReasoningGraph,
} from '../../../src/core/research/reasoning-records.js';
import {
  createDefaultWorktreeGraphState,
  openResearchGraph,
  projectResearchGraphsPayload,
  RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
  setGraphOpen,
  type WorktreeResearchBaseline,
} from '../../../src/core/research/research-graph-projection.js';
import {
  adaptCoreRuntimeNodeGraph,
  loadCoreRuntimeNodeGraph,
  type CoreRuntimeNodeGraphRequest,
} from '../../../src/core/research/runtime-node-graph.js';
import { validateResearchGraphsPayload } from '../../../packages/spec-viz/src/contract/research.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const ROOT_NODE_ID = 'a1111111-1111-4111-8111-111111111111';
const TASK_NODE_ID = 'b1111111-1111-4111-8111-111111111111';
const RUNTIME_NODE_ID = 'd1111111-1111-4111-8111-111111111111';
const WORKTREE_ROOT = '/worktrees/wt-audio';

const tempRoots: string[] = [];

afterEach(async () => {
  while (tempRoots.length > 0) {
    await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
  }
});

function buildAudioBaseline(): WorktreeResearchBaseline {
  const content = [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
    '** QUESTION Does disabling cross-frame attention increase WER?',
    ':PROPERTIES:',
    `:ID: ${QUESTION_ID}`,
    `:DOMAIN_ID: ${DOMAIN_ID}`,
    ':QUESTION: Does disabling cross-frame attention increase WER?',
    ':METRIC_REF: wer',
    ':STOP_CONDITION: sample threshold reached',
    ':VERSION: 1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** HYP HYP-A cross-frame attention helps noisy speech',
    ':PROPERTIES:',
    `:ID: ${HYP_ID}`,
    ':STATE: researching',
    `:QUESTION: ${QUESTION_ID}`,
    ':AUTHOR_ID: research-agent@1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
    '',
    '** EXP 音频跨帧注意力停用计划',
    ':PROPERTIES:',
    `:ID: ${EXP_ID}`,
    ':STATE: planned',
    `:HYP: ${HYP_ID}`,
    ':AUTHOR_ID: research-agent@1',
    ':VARIABLE: attention.cross_frame.enabled true -> false',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,research-agent',
    ':END:',
  ].join('\n');
  const doc = parseReasoningDocument(content, 'audio.org');
  return {
    worktreeRoot: WORKTREE_ROOT,
    baselineRef: 'gen-1',
    domains: [doc.domain!],
    referencedDomainIds: [DOMAIN_ID],
    graph: validateReasoningGraph([doc]),
    questionDagEdges: [{ from: DOMAIN_ID, to: QUESTION_ID, kind: 'child' }],
    bodyLinks: [],
    expRuntimeLinks: [
      {
        expId: EXP_ID,
        runtimeNodeId: RUNTIME_NODE_ID,
        scope: ['synthetic-noisy-speech@2026-12'],
        authorizationRef: 'runtime.graph.read',
      },
    ],
  };
}

function requestContext(overrides: Partial<CoreRuntimeNodeGraphRequest> = {}): CoreRuntimeNodeGraphRequest {
  return {
    contractVersion: RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
    worktreeRoot: WORKTREE_ROOT,
    baselineRef: 'gen-1',
    authorizationRef: 'runtime.graph.read',
    nodeId: RUNTIME_NODE_ID,
    ...overrides,
  };
}

function buildCoreNodeGraphResult() {
  return {
    root_node_uuids: [ROOT_NODE_ID],
    selected_node_uuid: RUNTIME_NODE_ID,
    nodes: [
      {
        node_uuid: ROOT_NODE_ID,
        handle: 'root-h',
        node_kind: 'root',
        title: 'Session root',
        summary: 'Top coordination root',
        state: 'completed',
        attempt: 1,
        revision: 1,
      },
      {
        node_uuid: TASK_NODE_ID,
        handle: 'task-h',
        node_kind: 'task',
        title: 'Implement slice',
        summary: 'Implement graph slice',
        state: 'active',
        attempt: 1,
        revision: 2,
        parent_node_uuids: [ROOT_NODE_ID],
      },
      {
        node_uuid: RUNTIME_NODE_ID,
        handle: 'cmd-h',
        node_kind: 'command',
        title: 'cargo test',
        summary: 'cargo test',
        state: 'verifying',
        attempt: 1,
        revision: 3,
        command: {
          ended: true,
          termination_reason: 'succeeded',
          exit_code: 0,
          output_summary: 'ok',
          stdout_summary: 'ok stdout',
          stderr_summary: 'warn stderr',
          stdout_truncated: false,
          stderr_truncated: false,
          env_keys: ['CMD_KEY'],
        },
      },
    ],
    edges: [
      {
        edge_uuid: 'e-sp-1',
        kind: 'spawned',
        from_node_uuid: ROOT_NODE_ID,
        to_node_uuid: TASK_NODE_ID,
        created_ms: 10,
        origin: 'dispatch:1',
      },
      {
        edge_uuid: 'e-vf-1',
        kind: 'verifies',
        from_node_uuid: RUNTIME_NODE_ID,
        to_node_uuid: TASK_NODE_ID,
        created_ms: 20,
        origin: 'verify:1',
      },
    ],
    omitted_edge_count: 1,
  };
}

async function installFakeTorcho(scriptBody: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'torcho-graph-'));
  tempRoots.push(dir);
  const file = path.join(dir, 'torcho');
  await fs.writeFile(file, [`#!${process.execPath}`, scriptBody, ''].join('\n'), { mode: 0o755 });
  return file;
}

describe('Core runtime-node-graph adaptation', () => {
  it('adapts the persisted Core node.graph result into a runtime projection', () => {
    const projection = adaptCoreRuntimeNodeGraph(requestContext(), buildCoreNodeGraphResult());
    expect(projection).toEqual({
      contractVersion: RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
      worktreeRoot: WORKTREE_ROOT,
      baselineRef: 'gen-1',
      authorizationRef: 'runtime.graph.read',
      nodes: [
        { id: ROOT_NODE_ID, state: 'completed', kind: 'root' },
        { id: TASK_NODE_ID, state: 'active', kind: 'task' },
        {
          id: RUNTIME_NODE_ID,
          state: 'verifying',
          kind: 'command',
          terminationReason: 'succeeded',
          exitCode: 0,
        },
      ],
      edges: [
        { from: ROOT_NODE_ID, to: TASK_NODE_ID, kind: 'spawned' },
        { from: RUNTIME_NODE_ID, to: TASK_NODE_ID, kind: 'verifies' },
      ],
    });
  });

  it('accepts an empty persisted graph as an available projection', () => {
    expect(
      adaptCoreRuntimeNodeGraph(requestContext(), {
        root_node_uuids: [],
        nodes: [],
        edges: [],
        omitted_edge_count: 0,
      })
    ).toEqual({
      contractVersion: RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
      worktreeRoot: WORKTREE_ROOT,
      baselineRef: 'gen-1',
      authorizationRef: 'runtime.graph.read',
      nodes: [],
      edges: [],
    });
  });

  it('fails closed when contract version, request context, or Core payload is invalid', () => {
    const raw = buildCoreNodeGraphResult();
    expect(adaptCoreRuntimeNodeGraph(requestContext({ contractVersion: 'runtime-node-graph-v0' }), raw)).toBeUndefined();
    expect(adaptCoreRuntimeNodeGraph(requestContext({ contractVersion: '' }), raw)).toBeUndefined();
    expect(adaptCoreRuntimeNodeGraph(requestContext({ worktreeRoot: '' }), raw)).toBeUndefined();
    expect(adaptCoreRuntimeNodeGraph(requestContext({ baselineRef: ' ' }), raw)).toBeUndefined();
    expect(adaptCoreRuntimeNodeGraph(requestContext({ authorizationRef: '' }), raw)).toBeUndefined();
    expect(adaptCoreRuntimeNodeGraph(requestContext(), { error: { kind: 'role_denied' } })).toBeUndefined();
    expect(adaptCoreRuntimeNodeGraph(requestContext(), { nodes: [], edges: 'nope' })).toBeUndefined();

    const dangling = structuredClone(raw);
    dangling.edges[0]!.to_node_uuid = '00000000-0000-4000-8000-000000000000';
    expect(adaptCoreRuntimeNodeGraph(requestContext(), dangling)).toBeUndefined();

    const duplicate = structuredClone(raw);
    duplicate.nodes.push(structuredClone(duplicate.nodes[0]!));
    expect(adaptCoreRuntimeNodeGraph(requestContext(), duplicate)).toBeUndefined();

    const badExit = structuredClone(raw);
    badExit.nodes[2]!.command!.exit_code = 0.5;
    expect(adaptCoreRuntimeNodeGraph(requestContext(), badExit)).toBeUndefined();
  });
});

describe('Core runtime-node-graph execution graph integration', () => {
  it('shows Core state without overwriting EXP or HYP research state and validates through spec-viz', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read', 'runtime.graph.read'] };
    const projection = adaptCoreRuntimeNodeGraph(requestContext(), buildCoreNodeGraphResult());
    const state = setGraphOpen(
      createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef),
      'execution',
      true
    );

    const graph = openResearchGraph(baseline, state, reader, 'execution', projection);
    expect(graph.status).toBe('open');
    if (graph.status === 'open' && graph.graph === 'execution') {
      expect(graph.nodes.map((node) => node.id)).toEqual([ROOT_NODE_ID, TASK_NODE_ID, RUNTIME_NODE_ID]);
      expect(graph.nodes[2]).toMatchObject({
        state: 'verifying',
        kind: 'command',
        terminationReason: 'succeeded',
        exitCode: 0,
      });
      expect(graph.crossGraphLinks).toEqual([
        {
          sourceId: EXP_ID,
          targetId: RUNTIME_NODE_ID,
          kind: 'exp_runtime',
          scope: ['synthetic-noisy-speech@2026-12'],
          authorizationRef: 'runtime.graph.read',
          displayOnly: true,
          entersMachineClosure: false,
        },
      ]);
    }

    expect(baseline.graph.entities.get(EXP_ID)?.properties.STATE).toBe('planned');
    expect(baseline.graph.entities.get(HYP_ID)?.properties.STATE).toBe('researching');

    const payload = projectResearchGraphsPayload({
      enablement: { enabled: true, researchRoot: `${WORKTREE_ROOT}/tspec/research`, rootPresent: true },
      baseline,
      viewState: state,
      reader,
      runtimeSnapshot: projection,
    });
    expect(payload).toBeDefined();
    expect(validateResearchGraphsPayload(payload!).ok).toBe(true);
  });

  it('keeps the execution graph blocked without partial nodes when Core projection is unavailable', () => {
    const baseline = buildAudioBaseline();
    const reader = { readerId: 'research-agent', permissions: ['research.read', 'runtime.graph.read'], adjudicator: 'owner' };
    const state = setGraphOpen(
      createDefaultWorktreeGraphState(baseline.worktreeRoot, baseline.baselineRef),
      'execution',
      true
    );

    expect(openResearchGraph(baseline, state, reader, 'execution')).toEqual({
      status: 'blocked',
      graph: 'execution',
      code: 'engine_unavailable',
      message: 'Core runtime-node-graph projection is unavailable',
      adjudicator: 'owner',
    });
  });
});

describe('torcho get --graph CLI loading', () => {
  it.skipIf(process.platform === 'win32')('invokes torcho get <node_uuid> --graph and adapts stdout', async () => {
    const argsFile = path.join(os.tmpdir(), `torcho-graph-args-${process.pid}-${Date.now()}.json`);
    tempRoots.push(argsFile);
    const executable = await installFakeTorcho(
      [
        "const fs = require('node:fs');",
        `fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));`,
        `process.stdout.write(${JSON.stringify(JSON.stringify(buildCoreNodeGraphResult()))});`,
      ].join('\n')
    );

    const projection = await loadCoreRuntimeNodeGraph({ ...requestContext(), executablePath: executable });
    expect(projection?.nodes.map((node) => node.id)).toEqual([ROOT_NODE_ID, TASK_NODE_ID, RUNTIME_NODE_ID]);
    expect(JSON.parse(await fs.readFile(argsFile, 'utf8'))).toEqual(['get', RUNTIME_NODE_ID, '--graph']);
  });

  it.skipIf(process.platform === 'win32')('fails closed when torcho exits non-zero, returns invalid JSON, or times out', async () => {
    const failing = await installFakeTorcho('process.exit(1);');
    expect(await loadCoreRuntimeNodeGraph({ ...requestContext(), executablePath: failing })).toBeUndefined();

    const invalid = await installFakeTorcho("process.stdout.write('not-json');");
    expect(await loadCoreRuntimeNodeGraph({ ...requestContext(), executablePath: invalid })).toBeUndefined();

    const slow = await installFakeTorcho('setTimeout(() => process.exit(0), 5000);');
    expect(
      await loadCoreRuntimeNodeGraph({ ...requestContext(), executablePath: slow, timeoutMs: 50 })
    ).toBeUndefined();
  });

  it('fails closed without spawning when the request context is incomplete', async () => {
    expect(
      await loadCoreRuntimeNodeGraph({
        ...requestContext({ authorizationRef: '' }),
        executablePath: path.join(os.tmpdir(), 'missing-torcho'),
      })
    ).toBeUndefined();
  });
});
