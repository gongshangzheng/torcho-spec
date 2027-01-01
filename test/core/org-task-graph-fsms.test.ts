import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadGlobalFsmGraphs,
  startOrgTaskGraphServer,
  type GlobalFsmGraph,
} from '../../src/core/org-task-graph-serve.js';
import { runCLI } from '../helpers/run-cli.js';

const tempRoots: string[] = [];
const runningServers: Array<{ close: () => Promise<void> }> = [];
const coreFsmIds = ['change', 'criterion-settlement', 'decision', 'task'];

afterEach(async () => {
  while (runningServers.length > 0) await runningServers.pop()!.close();
  while (tempRoots.length > 0) {
    await fs.rm(tempRoots.pop()!, { recursive: true, force: true });
  }
});

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-graph-fsms-'));
  tempRoots.push(root);
  const changeDir = path.join(root, 'tspec', 'changes', 'sample-change');
  await fs.mkdir(changeDir, { recursive: true });
  await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
  await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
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

async function getJson(port: number, pathname: string): Promise<{ status: number; body: unknown }> {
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
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(body) });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

describe('global FSM exposure in org-task-graph-serve', () => {
  it('loads all 4 baseline FSMs from the repository root with ModelGraph-compatible fields', async () => {
    const graphs = await loadGlobalFsmGraphs(process.cwd());
    expect(graphs.map((graph) => graph.id)).toEqual(expect.arrayContaining(coreFsmIds));
    for (const graph of graphs) {
      expect(graph.kind).toBe('fsm');
      expect(graph.title).toBe(graph.id);
      expect(graph.mode).toBe('full');
      if (coreFsmIds.includes(graph.id)) expect(graph.lifecycle).toBe('terminating');
      expect(graph.path).toBe(`fsms/${graph.id}.mmd`);
      expect(graph.nodes.length).toBeGreaterThan(0);
      expect(graph.edges.length).toBeGreaterThan(0);
    }
    const taskGraph = graphs.find((graph) => graph.id === 'task')!;
    expect(taskGraph.nodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(['TODO', 'DOING', 'VERIFY', 'DONE', 'WAITING', 'CANCELLED', 'ABORTED'])
    );
    expect(taskGraph.edges.some((edge) => edge.from === 'DOING' && edge.to === 'VERIFY')).toBe(true);
  });

  it('returns empty list when tspec/fsms/ is absent and does not fall back to legacy paths', async () => {
    const root = await makeRoot();
    await fs.writeFile(
      path.join(root, 'tspec', 'model.mmd'),
      '%% tspec-fsm: mode=full target=legacy\nstateDiagram-v2\n  [*] --> Idle\n  Idle --> [*]\n'
    );
    expect(await loadGlobalFsmGraphs(root)).toEqual([]);
  });

  it('rejects invalid or legacy-header FSM files explicitly', async () => {
    const root = await makeRoot();
    const fsmsDir = path.join(root, 'tspec', 'fsms');
    await fs.mkdir(fsmsDir, { recursive: true });
    await fs.writeFile(
      path.join(fsmsDir, 'legacy.mmd'),
      '%% tspec-fsm: mode=full target=legacy\nstateDiagram-v2\n  [*] --> Idle\n  Idle --> [*]\n'
    );
    await expect(loadGlobalFsmGraphs(root)).rejects.toThrow(/Invalid global FSM files[\s\S]*target/);
  });

  it('exposes global FSMs from GET /api/fsms and GET /api/graph?change=<name>', async () => {
    const root = await makeRoot();
    const fsmsDir = path.join(root, 'tspec', 'fsms');
    await fs.mkdir(fsmsDir, { recursive: true });
    await fs.copyFile(
      path.join(process.cwd(), 'tspec', 'fsms', 'change.mmd'),
      path.join(fsmsDir, 'change.mmd')
    );
    await fs.copyFile(
      path.join(process.cwd(), 'tspec', 'fsms', 'task.mmd'),
      path.join(fsmsDir, 'task.mmd')
    );

    const server = await startOrgTaskGraphServer({
      planningRoot: root,
      changeNames: ['sample-change'],
      initialChange: 'sample-change',
      port: 0,
    });
    runningServers.push(server);

    const fsmsRes = await getJson(server.port, '/api/fsms');
    expect(fsmsRes.status).toBe(200);
    const fsms = (fsmsRes.body as { fsms: GlobalFsmGraph[] }).fsms;
    expect(fsms.map((graph) => graph.id)).toEqual(['change', 'task']);

    const graphRes = await getJson(server.port, '/api/graph?change=sample-change');
    expect(graphRes.status).toBe(200);
    expect((graphRes.body as { graphs: GlobalFsmGraph[] }).graphs).toEqual(fsms);
  });

  it('matches tspec fsm list/show CLI outputs and preserves change/task terminal invariants', async () => {
    const repoRoot = process.cwd();
    const listRes = await runCLI(['fsm', 'list', '--json'], { cwd: repoRoot });
    expect(listRes.exitCode, listRes.stdout + listRes.stderr).toBe(0);
    const cliSlugs = (JSON.parse(listRes.stdout) as Array<{ slug: string }>).map((item) => item.slug).sort();

    const server = await startOrgTaskGraphServer({
      planningRoot: repoRoot,
      changeNames: ['tspec-baseline-specs-and-fsm'],
      initialChange: 'tspec-baseline-specs-and-fsm',
      port: 0,
    });
    runningServers.push(server);

    const fsmsRes = await getJson(server.port, '/api/fsms');
    expect(fsmsRes.status).toBe(200);
    const fsms = (fsmsRes.body as { fsms: GlobalFsmGraph[] }).fsms;
    expect(fsms.map((graph) => graph.id)).toEqual(cliSlugs);
    expect(cliSlugs).toEqual(expect.arrayContaining(coreFsmIds));

    for (const graph of fsms) {
      const showRes = await runCLI(['fsm', 'show', graph.id, '--json'], { cwd: repoRoot });
      expect(showRes.exitCode, showRes.stdout + showRes.stderr).toBe(0);
      const shown = JSON.parse(showRes.stdout) as {
        slug: string;
        path: string;
        mode: string;
        lifecycle: string;
        stateCount: number;
        transitionCount: number;
        states: Array<{ id: string }>;
      };
      expect(shown.slug).toBe(graph.id);
      expect(shown.path).toBe(graph.path);
      expect(shown.mode).toBe(graph.mode);
      expect(shown.lifecycle).toBe(graph.lifecycle);
      expect(shown.stateCount).toBe(graph.nodes.length);
      expect(shown.transitionCount).toBe(graph.edges.length);
      expect(shown.states.map((state) => state.id)).toEqual(graph.nodes.map((node) => node.id));
    }

    const changeGraph = fsms.find((graph) => graph.id === 'change')!;
    const changeTerminalSources = changeGraph.edges
      .filter((edge) => edge.to === '[*]')
      .map((edge) => edge.from)
      .sort();
    expect(changeTerminalSources).toEqual(['ChangeCancelled', 'ChangeCompleted']);
    const abortedTargets = changeGraph.edges
      .filter((edge) => edge.from === 'ChangeAborted')
      .map((edge) => edge.to)
      .sort();
    expect(abortedTargets).toEqual(['ChangeActive', 'ChangeCancelled']);

    const taskGraph = fsms.find((graph) => graph.id === 'task')!;
    const taskAbortedTargets = taskGraph.edges
      .filter((edge) => edge.from === 'ABORTED')
      .map((edge) => edge.to)
      .sort();
    expect(taskAbortedTargets).toEqual(['CANCELLED', 'DOING', 'TODO']);
    const cancelledRecoveryTargets = taskGraph.edges
      .filter((edge) => edge.from === 'CANCELLED' && edge.to !== '[*]')
      .map((edge) => edge.to);
    expect(cancelledRecoveryTargets).toEqual([]);
  });

  it('rejects broken cross-machine calls in loadGlobalFsmGraphs', async () => {
    const root = await makeRoot();
    const fsmsDir = path.join(root, 'tspec', 'fsms');
    await fs.mkdir(fsmsDir, { recursive: true });
    await fs.writeFile(
      path.join(fsmsDir, 'agent.mmd'),
      [
        '%% tspec-fsm: mode=full slug=agent lifecycle=terminating',
        '%% id: 22222222-2222-4222-8222-222222222222',
        'stateDiagram-v2',
        '  [*] --> Running',
        '  Running --> Done : HeadEnded',
        '  Done --> [*]',
      ].join('\n')
    );
    await fs.writeFile(
      path.join(fsmsDir, 'node.mmd'),
      [
        '%% tspec-fsm: mode=full slug=node lifecycle=terminating',
        '%% id: 11111111-1111-4111-8111-111111111111',
        '%% ref: agent=22222222-2222-4222-8222-222222222222',
        'stateDiagram-v2',
        '  [*] --> Active',
        '  Active --> Done : Finish / agent.MissingEvent',
        '  Done --> [*]',
      ].join('\n')
    );
    await expect(loadGlobalFsmGraphs(root)).rejects.toThrow(
      /Invalid global FSM files[\s\S]*undeclared event "MissingEvent" on FSM "agent"/
    );
  });
});
