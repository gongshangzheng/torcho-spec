import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadResearchGraphsPayload,
  startOrgTaskGraphServer,
} from '../../src/core/org-task-graph-serve.js';
import { RESEARCH_TYP_TODO_VALUE } from '../../src/core/research/org-entity-model.js';
import { parseReasoningDocument, validateReasoningGraph } from '../../src/core/research/reasoning-records.js';
import {
  RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
  type RuntimeNodeGraphProjection,
  type WorktreeResearchBaseline,
} from '../../src/core/research/research-graph-projection.js';
import {
  createDefaultResearchViewState,
  navigateResearchCrossGraph,
  validateResearchGraphsPayload,
} from '../../packages/spec-viz/src/contract/research.js';
import { validateSnapshot } from '../../packages/spec-viz/src/contract/validate.js';

const DOMAIN_ID = '11111111-1111-4111-8111-111111111111';
const Q_ID = '22222222-2222-4222-8222-222222222222';
const HYP_ID = '33333333-3333-4333-8333-333333333333';
const RUNTIME_NODE_ID = '99999999-9999-4999-8999-999999999999';

const tempRoots: string[] = [];
const runningServers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  while (runningServers.length > 0) await runningServers.pop()!.close();
  while (tempRoots.length > 0) {
    await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
  }
});

async function makeRoot(researchEnabled: boolean): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-graph-research-'));
  tempRoots.push(root);
  const changeDir = path.join(root, 'tspec', 'changes', 'sample-change');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(
    path.join(root, 'tspec', 'config.yaml'),
    researchEnabled
      ? 'schema: spec-driven-org\nresearch:\n  enabled: true\n'
      : 'schema: spec-driven-org\n'
  );
  if (researchEnabled) {
    await fs.mkdir(path.join(root, 'tspec', 'research'), { recursive: true });
  }
  await fs.writeFile(changeDir + '/.tspec.yaml', 'schema: spec-driven-org\n');
  await fs.writeFile(
    path.join(changeDir, 'tasks.org'),
    [
      '#+TITLE: Tasks',
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED ABORTED',
      '* TODO Sample task',
      ':PROPERTIES:',
      ':ID: sample-task-id',
      ':END:',
      '',
    ].join('\n')
  );
  return root;
}

function buildBaseline(root: string): WorktreeResearchBaseline {
  const org = [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,agent',
    '',
    '** QUESTION Does disabling cross-frame attention increase WER?',
    ':PROPERTIES:',
    `:ID: ${Q_ID}`,
    `:DOMAIN_ID: ${DOMAIN_ID}`,
    ':QUESTION: Does disabling cross-frame attention increase WER?',
    ':METRIC_REF: wer',
    ':STOP_CONDITION: sample threshold reached',
    ':VERSION: 1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,agent',
    ':END:',
    '',
    '** HYP Cross-frame attention lowers latency',
    ':PROPERTIES:',
    `:ID: ${HYP_ID}`,
    ':STATE: researching',
    `:QUESTION: ${Q_ID}`,
    ':AUTHOR_ID: agent@1',
    ':SCOPE: synthetic-noisy-speech@2026-12',
    ':READERS: owner,agent',
    ':END:',
    '',
  ].join('\n');
  const doc = parseReasoningDocument(org, 'tspec/research/audio.org');
  const graph = validateReasoningGraph([doc]);
  expect(graph.valid).toBe(true);
  return {
    worktreeRoot: root,
    baselineRef: 'rev-1',
    domains: [doc.domain!],
    referencedDomainIds: [DOMAIN_ID],
    graph,
    questionDagEdges: [{ from: DOMAIN_ID, to: Q_ID, kind: 'child' }],
    bodyLinks: [],
    expRuntimeLinks: [],
  };
}

function buildRuntimeSnapshot(root: string): RuntimeNodeGraphProjection {
  return {
    contractVersion: RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
    worktreeRoot: root,
    baselineRef: 'rev-1',
    authorizationRef: 'runtime.graph.read',
    nodes: [
      {
        id: RUNTIME_NODE_ID,
        state: 'Verifying',
        kind: 'command',
        runId: 'run-1',
        terminationReason: 'succeeded',
        exitCode: 0,
      },
    ],
    edges: [],
  };
}

async function getJson(port: number, pathname: string): Promise<{ status: number; body: Record<string, unknown> }> {
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method: 'GET',
        headers: { host: `127.0.0.1:${port}` },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(body) as Record<string, unknown> });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function readFirstSnapshotEvent(port: number, pathname: string): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: pathname,
        method: 'GET',
        headers: { host: `127.0.0.1:${port}` },
      },
      (response) => {
        let buffer = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          buffer += chunk;
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const eventLine = block.split('\n').find((line) => line.startsWith('event: '));
            const dataLine = block.split('\n').find((line) => line.startsWith('data: '));
            if (eventLine === 'event: snapshot' && dataLine) {
              req.destroy();
              resolve(JSON.parse(dataLine.slice('data: '.length)) as Record<string, unknown>);
              return;
            }
          }
        });
        response.on('error', () => { /* Closed intentionally after snapshot event. */ });
      }
    );
    req.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
    });
    req.end();
  });
}

describe('research graph projection exposure in org-task-graph-serve', () => {
  it('omits research payload on ordinary projects and returns 404 research_disabled on GET /api/research', async () => {
    const root = await makeRoot(false);
    const server = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      research: {
        baseline: buildBaseline(root),
        reader: { readerId: 'agent', permissions: ['research.read'], adjudicator: 'owner' },
      },
    });
    runningServers.push(server);

    expect(
      loadResearchGraphsPayload(
        root,
        {
          baseline: buildBaseline(root),
          reader: { readerId: 'agent', permissions: ['research.read'], adjudicator: 'owner' },
        },
        { question: true, knowledge: true, execution: true }
      )
    ).toBeUndefined();

    const researchRes = await getJson(server.port, '/api/research');
    expect(researchRes.status).toBe(404);
    expect(researchRes.body.code).toBe('research_disabled');

    const graphRes = await getJson(server.port, '/api/graph?change=sample-change');
    expect(graphRes.status).toBe(200);
    expect(graphRes.body).not.toHaveProperty('research');

    const snapshotEvent = await readFirstSnapshotEvent(server.port, '/api/events?change=sample-change');
    expect(snapshotEvent).not.toHaveProperty('research');
  });

  it('fails closed with 404 research_unavailable when enabled without projection input', async () => {
    const root = await makeRoot(true);
    const server = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
    });
    runningServers.push(server);

    const researchRes = await getJson(server.port, '/api/research');
    expect(researchRes.status).toBe(404);
    expect(researchRes.body.code).toBe('research_unavailable');

    const graphRes = await getJson(server.port, '/api/graph?change=sample-change');
    expect(graphRes.status).toBe(200);
    expect(graphRes.body).not.toHaveProperty('research');
  });

  it('serves default-closed and on-demand authorized research payloads validated by spec-viz on /api/research, /api/graph, and SSE snapshot', async () => {
    const root = await makeRoot(true);
    const baseline = buildBaseline(root);
    const server = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      research: {
        baseline,
        reader: { readerId: 'agent', permissions: ['research.read', 'runtime.graph.read'], adjudicator: 'owner' },
        runtimeSnapshot: buildRuntimeSnapshot(root),
      },
    });
    runningServers.push(server);

    const defaultRes = await getJson(server.port, '/api/research');
    expect(defaultRes.status).toBe(200);
    const defaultValidated = validateResearchGraphsPayload(defaultRes.body.research);
    expect(defaultValidated.ok).toBe(true);
    if (defaultValidated.ok) {
      expect(defaultValidated.value.graphs.question.status).toBe('closed');
      expect(defaultValidated.value.graphs.knowledge.status).toBe('closed');
      expect(defaultValidated.value.graphs.execution.status).toBe('closed');
    }

    const selectiveRes = await getJson(server.port, '/api/research?open=question,knowledge');
    expect(selectiveRes.status).toBe(200);
    const selectiveValidated = validateResearchGraphsPayload(selectiveRes.body.research);
    expect(selectiveValidated.ok).toBe(true);
    if (selectiveValidated.ok) {
      expect(selectiveValidated.value.graphs.question.status).toBe('open');
      expect(selectiveValidated.value.graphs.knowledge.status).toBe('open');
      expect(selectiveValidated.value.graphs.execution.status).toBe('closed');
    }

    const execRes = await getJson(server.port, '/api/research?open=execution');
    expect(execRes.status).toBe(200);
    const execValidated = validateResearchGraphsPayload(execRes.body.research);
    expect(execValidated.ok).toBe(true);
    if (execValidated.ok && execValidated.value.graphs.execution.status === 'open' && execValidated.value.graphs.execution.graph === 'execution') {
      expect(execValidated.value.graphs.execution.nodes[0]?.id).toBe(RUNTIME_NODE_ID);
    }

    const badRes = await getJson(server.port, '/api/research?open=unknown');
    expect(badRes.status).toBe(400);

    const graphRes = await getJson(server.port, '/api/graph?change=sample-change&open=question');
    expect(graphRes.status).toBe(200);
    const graphResearch = validateResearchGraphsPayload(graphRes.body.research);
    expect(graphResearch.ok).toBe(true);
    if (graphResearch.ok) {
      expect(graphResearch.value.graphs.question.status).toBe('open');
      expect(graphResearch.value.graphs.knowledge.status).toBe('closed');
      expect(graphResearch.value.graphs.execution.status).toBe('closed');
    }

    const badGraphRes = await getJson(server.port, '/api/graph?change=sample-change&open=bogus');
    expect(badGraphRes.status).toBe(400);

    const snapshotEvent = await readFirstSnapshotEvent(server.port, '/api/events?change=sample-change');
    const eventResearch = validateResearchGraphsPayload(snapshotEvent.research);
    expect(eventResearch.ok).toBe(true);
    if (eventResearch.ok) {
      expect(eventResearch.value.graphs.question.status).toBe('closed');
      expect(eventResearch.value.graphs.knowledge.status).toBe('closed');
      expect(eventResearch.value.graphs.execution.status).toBe('closed');
    }
  });

  it('blocks unauthorized readers without returning partial nodes', async () => {
    const root = await makeRoot(true);
    const server = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      research: {
        baseline: buildBaseline(root),
        reader: { readerId: 'guest', permissions: [], adjudicator: 'owner' },
      },
    });
    runningServers.push(server);

    const res = await getJson(server.port, '/api/research?open=knowledge');
    expect(res.status).toBe(200);
    const validated = validateResearchGraphsPayload(res.body.research);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.value.graphs.knowledge.status).toBe('blocked');
      expect(JSON.stringify(validated.value)).not.toContain(HYP_ID);
    }
  });

  it('round-trips full audio, reuse-blocked, and runtime payload through GET /api/research and spec-viz contract validation', async () => {
    const expId = '44444444-4444-4444-8444-444444444444';
    const obsId = '55555555-5555-4555-8555-555555555555';
    const concId = '66666666-6666-4666-8666-666666666666';
    const judgmentId = '77777777-7777-4777-8777-777777777777';
    const replacementConcId = '88888888-8888-4888-8888-888888888888';
    const root = await makeRoot(true);
    const org = [
      `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
      `#+DOMAIN_ID: ${DOMAIN_ID}`,
      '#+DOMAIN_VERSION: research-v1',
      '#+DOMAIN_SCOPE: audio-attention',
      '#+DOMAIN_READERS: owner,agent',
      '',
      '** QUESTION Does disabling cross-frame attention increase WER?',
      ':PROPERTIES:',
      `:ID: ${Q_ID}`,
      `:DOMAIN_ID: ${DOMAIN_ID}`,
      ':QUESTION: Does disabling cross-frame attention increase WER?',
      ':METRIC_REF: wer',
      ':STOP_CONDITION: sample threshold reached',
      ':VERSION: 1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,agent',
      ':END:',
      '',
      '** HYP Cross-frame attention helps noisy speech',
      ':PROPERTIES:',
      `:ID: ${HYP_ID}`,
      ':STATE: testing',
      `:QUESTION: ${Q_ID}`,
      ':AUTHOR_ID: agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,agent',
      ':END:',
      '',
      '** EXP Audio attention ablation',
      ':PROPERTIES:',
      `:ID: ${expId}`,
      ':STATE: planned',
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: agent@1',
      ':VARIABLE: attention.cross_frame.enabled true -> false',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,agent',
      ':END:',
      '',
      '** OBS Anomaly seed WER spike',
      ':PROPERTIES:',
      `:ID: ${obsId}`,
      ':ATTR: anomaly',
      ':AUTHOR_ID: agent@1',
      ':SOURCE: artifact:audio-seed-run@v1',
      ':OBSERVED_AT: 2026-12-23T00:00:00Z',
      `:EXP: ${expId}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,agent',
      ':END:',
      '',
      '** CONC Audio conclusion draft',
      ':PROPERTIES:',
      `:ID: ${concId}`,
      `:HYP: ${HYP_ID}`,
      `:FROM: ${expId}`,
      ':AUTHOR_ID: agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,agent',
      ':END:',
      '',
      '** JUDGMENT Acceptance judgment draft',
      ':PROPERTIES:',
      `:ID: ${judgmentId}`,
      ':JUDGE_KIND: program',
      ':JUDGE_ID: acceptance-verifier@1',
      `:TARGET: ${concId}`,
      `:EVIDENCE: ${expId}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,agent',
      ':END:',
      '',
    ].join('\n');
    const doc = parseReasoningDocument(org, 'tspec/research/audio.org');
    const graph = validateReasoningGraph([doc]);
    expect(graph.valid).toBe(true);

    const baseline: WorktreeResearchBaseline = {
      worktreeRoot: root,
      baselineRef: 'rev-1',
      domains: [doc.domain!],
      referencedDomainIds: [DOMAIN_ID],
      graph,
      questionDagEdges: [{ from: DOMAIN_ID, to: Q_ID, kind: 'child' }],
      bodyLinks: [
        {
          sourceId: concId,
          targetId: 'criterion:task-reuse#c1',
          kind: 'conc_criterion',
          scope: ['synthetic-noisy-speech@2026-12'],
          authorizationRef: 'conclusion.reuse',
          authorized: true,
          summary: 'Reuse criterion',
        },
        {
          sourceId: judgmentId,
          targetId: 'evidence:task-1#e1',
          kind: 'judgment_evidence',
          scope: ['synthetic-noisy-speech@2026-12'],
          authorizationRef: 'research.read',
          authorized: true,
          summary: 'Evidence entry',
        },
      ],
      expRuntimeLinks: [
        {
          expId,
          runtimeNodeId: RUNTIME_NODE_ID,
          scope: ['synthetic-noisy-speech@2026-12'],
          authorizationRef: 'runtime.graph.read',
        },
      ],
      conclusionReuse: [
        {
          concId,
          targetVersion: '2026-12-v2',
          authorizationRef: 'conclusion.reuse',
          authorized: false,
          adjudicator: 'owner',
          replacementConcId,
        },
      ],
    };

    const server = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
      research: {
        baseline,
        reader: { readerId: 'agent', permissions: ['research.read', 'runtime.graph.read'], adjudicator: 'owner' },
        runtimeSnapshot: buildRuntimeSnapshot(root),
      },
    });
    runningServers.push(server);

    const res = await getJson(server.port, '/api/research?open=question,knowledge,execution');
    expect(res.status).toBe(200);
    const validatedResearch = validateResearchGraphsPayload(res.body.research);
    expect(validatedResearch.ok).toBe(true);
    if (!validatedResearch.ok) return;

    const validatedSnapshot = validateSnapshot({
      schemaVersion: 1,
      change: { id: 'sample-change', title: 'Sample Change' },
      revision: 'rev-1',
      nodes: [{ id: 'sample-task-id', kind: 'task', title: 'Sample task' }],
      edges: [],
      research: res.body.research,
    });
    expect(validatedSnapshot.ok).toBe(true);

    expect(JSON.stringify(res.body.research)).not.toContain(replacementConcId);
    const nav = navigateResearchCrossGraph(
      validatedResearch.value,
      createDefaultResearchViewState(),
      concId,
      'conc_criterion'
    );
    expect(nav).toEqual({
      status: 'folded',
      sourceId: concId,
      kind: 'conc_criterion',
      code: 'authorization_missing',
      adjudicator: 'owner',
      missingPermission: 'conclusion.reuse',
      reuseStatus: 'stopped/reuse-blocked',
    });
  });
});
