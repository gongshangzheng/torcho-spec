import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { readWikiCore } from '../../src/core/org-task-graph-wiki.js';
import { startOrgTaskGraphServer, type OrgTaskGraphServer } from '../../src/core/org-task-graph-serve.js';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

interface InstalledCoreDocument {
  executable: string;
  version: string;
  content: string;
  contentSha256: string;
}

function isWithinRepository(candidate: string): boolean {
  const relative = path.relative(REPO_ROOT, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function findInstalledCore(): string | null {
  const names = process.platform === 'win32' ? ['herdr-core.exe', 'hc.exe'] : ['herdr-core', 'hc'];
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    if (directory === '' || !path.isAbsolute(directory)) continue;
    for (const name of names) {
      const candidate = path.join(directory, name);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        fs.accessSync(candidate, fs.constants.X_OK);
        const realPath = fs.realpathSync.native(candidate);
        if (!isWithinRepository(realPath)) return realPath;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function readInstalledCoreDocument(executable: string): InstalledCoreDocument | null {
  try {
    const versionLine = execFileSync(executable, ['--version'], {
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: MAX_OUTPUT_BYTES,
    }).trim();
    if (!versionLine.startsWith('hc ')) return null;
    const version = versionLine.slice('hc '.length).split(/\r?\n/)[0]!.trim();
    if (version === '') return null;
    const stdout = execFileSync(executable, ['design-principles', '--json'], {
      encoding: 'utf8',
      timeout: 5_000,
      maxBuffer: MAX_OUTPUT_BYTES,
    });
    const parsed = JSON.parse(stdout) as Record<string, unknown>;
    if (parsed.schemaVersion !== 1) return null;
    if (parsed.coreVersion !== version) return null;
    if (typeof parsed.content !== 'string' || typeof parsed.contentSha256 !== 'string') return null;
    const actualSha256 = createHash('sha256').update(parsed.content, 'utf8').digest('hex');
    if (actualSha256 !== parsed.contentSha256) return null;
    return { executable, version, content: parsed.content, contentSha256: parsed.contentSha256 };
  } catch {
    return null;
  }
}

const installedCore = findInstalledCore();
const installedDocument = installedCore === null ? null : readInstalledCoreDocument(installedCore);

const tempRoots: string[] = [];
const runningServers: OrgTaskGraphServer[] = [];

afterEach(async () => {
  await Promise.all(runningServers.splice(0).map((server) => server.close()));
  while (tempRoots.length > 0) {
    await fsPromises.rm(tempRoots.pop()!, { recursive: true, force: true });
  }
});

async function makePlanningRoot(): Promise<string> {
  const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'wiki-real-core-'));
  tempRoots.push(root);
  const changeDir = path.join(root, 'tspec', 'changes', 'wiki-real');
  await fsPromises.mkdir(changeDir, { recursive: true });
  await fsPromises.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
  await fsPromises.writeFile(
    path.join(changeDir, 'tasks.org'),
    [
      '#+TSPEC_TASK_MODEL: workflow-v1',
      '#+TODO: TODO DOING | DONE CANCELLED',
      '* TODO Real core',
      ':PROPERTIES:',
      ':ID: 11111111-1111-4111-8111-111111111111',
      ':END:',
      '',
    ].join('\n')
  );
  return root;
}

describe('installed torcho-core consumer chain', () => {
  it.skipIf(installedDocument === null)(
    'reads the same v1 document that the installed hc design-principles --json command emits',
    async () => {
      const result = await readWikiCore({
        torchoCore: installedDocument!.executable,
        versionTimeoutMs: 5_000,
        readTimeoutMs: 5_000,
      });
      expect(result).toEqual({
        status: 'ready',
        schemaVersion: 1,
        coreVersion: installedDocument!.version,
        contentSha256: installedDocument!.contentSha256,
        content: installedDocument!.content,
      });
    }
  );

  it.skipIf(installedDocument === null)(
    'serves the installed core document through the read-only wiki endpoint without a cached copy',
    async () => {
      const root = await makePlanningRoot();
      const server = await startOrgTaskGraphServer({
        planningRoot: root,
        changeNames: ['wiki-real'],
        initialChange: 'wiki-real',
        port: 0,
        wiki: { torchoCore: installedDocument!.executable },
      });
      runningServers.push(server);
      const expected = {
        status: 'ready',
        schemaVersion: 1,
        coreVersion: installedDocument!.version,
        contentSha256: installedDocument!.contentSha256,
        content: installedDocument!.content,
      };
      for (let request = 0; request < 2; request += 1) {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/wiki`);
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual(expected);
      }
    }
  );
});
