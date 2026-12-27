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

const tempRoots: string[] = [];
const runningServers: Array<{ close: () => Promise<void> }> = [];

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
    expect(graphs.map((graph) => graph.id)).toEqual([
      'change',
      'criterion-settlement',
      'decision',
      'task',
    ]);
    for (const graph of graphs) {
      expect(graph.kind).toBe('fsm');
      expect(graph.title).toBe(graph.id);
      expect(graph.mode).toBe('full');
      expect(graph.lifecycle).toBe('terminating');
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
});
