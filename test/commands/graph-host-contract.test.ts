import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { shouldOpenGraphBrowser } from '../../src/commands/graph.js';
import { ORG_TASK_GRAPH_FORMAT_VERSION } from '../../src/core/org-task-graph.js';
import { cliProjectRoot, runCLI } from '../helpers/run-cli.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';

async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve, reject) =>
    server.listen(0, '127.0.0.1', resolve).once('error', reject)
  );
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  );
  return port;
}

async function waitForOutput(
  child: ChildProcess,
  predicate: () => boolean
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for graph host readiness line.');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.off('exit', onExit);
        resolve();
      }, 25);
      const onExit = (): void => {
        clearTimeout(timer);
        reject(new Error('Graph host exited before emitting serving line.'));
      };
      child.once('exit', onExit);
    });
  }
}

describe('graph host contract and interface isolation', () => {
  let cwd: string;
  const children = new Set<ChildProcess>();

  beforeEach(() => {
    cwd = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-graph-host-contract-'))
    );
    const changeDir = path.join(cwd, 'tspec', 'changes', 'demo');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(path.join(cwd, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    fs.writeFileSync(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        'id: 01950000-0000-7000-8000-0000000000d1',
        'slug: demo',
        'state: active',
        'created: "2026-01-01"',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TITLE: Tasks',
        '#+STARTUP: num',
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
        '',
        '* TODO Root Task',
        ':PROPERTIES:',
        ':ID: 11111111-1111-4111-8111-111111111111',
        ':HANDLE: root-task',
        ':END:',
        '',
        '** TODO Child Leaf',
        ':PROPERTIES:',
        ':ID: 22222222-2222-4222-8222-222222222222',
        ':HANDLE: child-leaf',
        ':END:',
        '',
      ].join('\n'),
      'utf8'
    );
  });

  afterEach(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }
    }
    children.clear();
    cleanupTempPath(cwd);
  });

  it('serves the App host contract on stderr, serves HTML and graph JSON, and exits on SIGTERM', async () => {
    expect(shouldOpenGraphBrowser(true, { DISPLAY: ':0' }, true)).toBe(false);

    const port = await freePort();
    const child = spawn(
      process.execPath,
      [
        path.join(cliProjectRoot, 'dist', 'cli', 'index.js'),
        'graph',
        '--no-open',
        '--port',
        String(port),
        '--cwd',
        cwd,
        '--change',
        'demo',
      ],
      {
        cwd: os.tmpdir(),
        env: { ...process.env, TSPEC_TELEMETRY: '0', OPEN_SPEC_INTERACTIVE: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    children.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });

    await waitForOutput(child, () => stderr.includes(`serving http://127.0.0.1:${port}/`));
    expect(stdout).toBe('');
    expect(stderr).toContain(`serving http://127.0.0.1:${port}/?change=demo`);

    const htmlResponse = await fetch(`http://127.0.0.1:${port}/?change=demo`);
    expect(htmlResponse.status).toBe(200);
    expect(await htmlResponse.text()).toContain('task-graph-data');

    const jsonResponse = await fetch(`http://127.0.0.1:${port}/api/graph?change=demo`);
    expect(jsonResponse.status).toBe(200);
    const payload = await jsonResponse.json() as {
      graph: { nodes: Array<{ handle?: string }> };
    };
    expect(payload.graph.nodes.length).toBeGreaterThan(0);

    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => resolve(code));
    });
    child.kill('SIGTERM');
    const exitCode = await Promise.race([
      exited,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('graph host did not exit after SIGTERM')), 5_000)
      ),
    ]);
    if (process.platform !== 'win32') {
      expect(exitCode).toBe(0);
    }

    const rebind = http.createServer();
    await new Promise<void>((resolve, reject) =>
      rebind.once('error', reject).listen(port, '127.0.0.1', resolve)
    );
    await new Promise<void>((resolve, reject) =>
      rebind.close((error) => (error ? reject(error) : resolve()))
    );
  }, 30_000);

  it('keeps model guidance and task query outputs free of tspec graph recommendations', async () => {
    const skillText = fs.readFileSync(
      path.join(cliProjectRoot, 'skills', 'tspec', 'SKILL.md'),
      'utf8'
    );
    expect(skillText).not.toContain('tspec graph');

    for (const args of [
      ['task', 'next', '--change', 'demo', '--json'],
      ['task', 'tree', '--change', 'demo', '--json'],
      ['task', 'show', 'child-leaf', '--change', 'demo', '--json'],
    ]) {
      const result = await runCLI(args, { cwd });
      expect(result.exitCode, `${args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(0);
      expect(result.stdout + result.stderr).not.toContain('tspec graph');
    }
  }, 30_000);

  it('documents separate names, fields, and versions for internal task graph, graph.list, and node.graph', () => {
    const doc = fs.readFileSync(
      path.join(cliProjectRoot, 'docs-lab', 'reference', 'graph-interfaces.md'),
      'utf8'
    );
    expect(doc).toContain('loadProjectedOrgTaskGraph');
    expect(doc).toContain(`ORG_TASK_GRAPH_FORMAT_VERSION\` = \`${ORG_TASK_GRAPH_FORMAT_VERSION}\``);
    expect(doc).toContain('graph.list');
    expect(doc).toContain('node.graph');
    expect(doc).toContain('RuntimeNodeGraphProjection');
    expect(doc).toContain('contractVersion');
    expect(doc).toContain('protocol: 1');
  });
});
