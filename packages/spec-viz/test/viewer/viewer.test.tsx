// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createFetchDataSource } from '../../src/host/dataSource.js';
import { fetchGlobalFsms, fetchResearchGraphs } from '../../src/viewer/main.js';
import type { ResearchGraphsPayload } from '../../src/contract/index.js';

const validResearch: ResearchGraphsPayload = {
  schemaVersion: 1,
  worktreeRoot: '/worktrees/wt-audio',
  baselineRef: 'rev-1',
  graphs: {
    question: { status: 'closed', graph: 'question', reason: 'closed_by_default' },
    knowledge: { status: 'closed', graph: 'knowledge', reason: 'closed_by_default' },
    execution: { status: 'closed', graph: 'execution', reason: 'closed_by_default' },
  },
};

describe('viewer /api/fsms and /api/research fetch helpers', () => {
  it('loads FSM graphs from /api/fsms and returns empty array on 404', async () => {
    const fsm = {
      id: 'task',
      kind: 'fsm',
      title: 'task',
      nodes: [{ id: 'TODO', label: 'TODO' }],
      edges: [],
    };
    const found = await fetchGlobalFsms(async (url) => {
      expect(String(url)).toBe('/api/fsms');
      return new Response(JSON.stringify({ fsms: [fsm, { invalid: true }] }), { status: 200 });
    });
    expect(found).toEqual([fsm]);

    const missing = await fetchGlobalFsms(async () => new Response('Not found', { status: 404 }));
    expect(missing).toEqual([]);
  });

  it('loads validated research payloads from /api/research with optional ?open= and returns undefined on 404', async () => {
    const requested: string[] = [];
    const fetchImpl: typeof fetch = async (url) => {
      requested.push(String(url));
      return new Response(JSON.stringify({ research: validResearch }), { status: 200 });
    };

    const closed = await fetchResearchGraphs({ question: false, knowledge: false, execution: false }, fetchImpl);
    expect(closed).toEqual(validResearch);

    const selective = await fetchResearchGraphs({ question: true, knowledge: false, execution: true }, fetchImpl);
    expect(selective).toEqual(validResearch);
    expect(requested).toEqual(['/api/research', '/api/research?open=question,execution']);

    const disabled = await fetchResearchGraphs(
      { question: false, knowledge: false, execution: false },
      async () => new Response(JSON.stringify({ code: 'research_disabled' }), { status: 404 })
    );
    expect(disabled).toBeUndefined();

    await expect(
      fetchResearchGraphs(
        { question: false, knowledge: false, execution: false },
        async () => new Response(JSON.stringify({ research: { schemaVersion: 99 } }), { status: 200 })
      )
    ).rejects.toThrow(/Invalid research payload/);
  });

  it('rejects malformed research or graphs fields in createFetchDataSource parseSnapshot', async () => {
    const baseSnapshot = {
      schemaVersion: 1,
      change: { id: 'c1', title: 'Change 1' },
      revision: 'r1',
      nodes: [{ id: 'n1', kind: 'task', title: 'Task 1' }],
      edges: [],
    };
    const badResearch = createFetchDataSource({
      snapshotUrl: '/snapshot',
      fetchImpl: async () =>
        new Response(JSON.stringify({ ...baseSnapshot, research: { schemaVersion: 99 } }), { status: 200 }),
    });
    const res1 = await badResearch.loadSnapshot();
    expect(res1.ok).toBe(false);
    if (!res1.ok) expect(res1.error.code).toBe('schema');

    const badGraphs = createFetchDataSource({
      snapshotUrl: '/snapshot',
      fetchImpl: async () =>
        new Response(JSON.stringify({ ...baseSnapshot, graphs: 'not-an-array' }), { status: 200 }),
    });
    const res2 = await badGraphs.loadSnapshot();
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.error.code).toBe('schema');

    const good = createFetchDataSource({
      snapshotUrl: '/snapshot',
      fetchImpl: async () =>
        new Response(JSON.stringify({ ...baseSnapshot, research: validResearch }), { status: 200 }),
    });
    const res3 = await good.loadSnapshot();
    expect(res3.ok).toBe(true);
  });
});
