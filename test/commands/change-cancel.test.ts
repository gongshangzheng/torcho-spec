import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'yaml';
import { runCLI } from '../helpers/run-cli.js';

async function seedChange(
  changesDir: string,
  slug: string,
  id: string,
  state: 'planning' | 'active' | 'aborted' | 'completed' | 'cancelled'
): Promise<string> {
  const dir = path.join(changesDir, slug);
  await fs.mkdir(path.join(dir, 'specs', 'demo-cap'), { recursive: true });
  await fs.mkdir(path.join(dir, 'fsms'), { recursive: true });
  await fs.writeFile(
    path.join(dir, '.tspec.yaml'),
    [
      'schema: spec-driven-org',
      `id: ${id}`,
      `slug: ${slug}`,
      `state: ${state}`,
      'created: 2026-12-27',
      '',
    ].join('\n'),
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'proposal.org'),
    `#+TITLE: ${slug}\n* Why\nTest change.\n`,
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'specs', 'demo-cap', 'spec.org'),
    '* ADDED Requirements\n** Requirement: Demo\nThe system SHALL NOT publish this delta.\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'fsms', `${slug}.mmd`),
    `%% tspec-fsm: mode=full slug=${slug} lifecycle=terminating\nstateDiagram-v2\n    [*] --> Idle : start\n    Idle --> [*] : done\n`,
    'utf8'
  );
  return dir;
}

describe('tspec change cancel', () => {
  let root: string;
  let changesDir: string;
  let archiveDir: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-change-cancel-'));
    changesDir = path.join(root, 'tspec', 'changes');
    archiveDir = path.join(changesDir, 'archive');
    await fs.mkdir(path.join(root, 'tspec', 'specs'), { recursive: true });
    await fs.mkdir(path.join(root, 'tspec', 'fsms'), { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('cancels planning and aborted changes without publishing specs or FSMs and rejects active in the same call', async () => {
    await seedChange(changesDir, 'old-api', '11111111-1111-4111-8111-111111111101', 'planning');
    await seedChange(changesDir, 'aborted-job', '11111111-1111-4111-8111-111111111102', 'aborted');
    await seedChange(changesDir, 'old-ui', '11111111-1111-4111-8111-111111111103', 'active');

    const res = await runCLI(
      ['change', 'cancel', 'old-api', 'old-ui', 'aborted-job', '--json'],
      { cwd: root }
    );
    expect(res.exitCode).toBe(1);
    const payload = JSON.parse(res.stdout) as {
      results: Array<{
        change: string;
        cancelled: boolean;
        fromState?: string;
        state?: string;
        archivePath?: string;
        status?: Array<{ code: string }>;
      }>;
    };
    expect(payload.results).toHaveLength(3);
    expect(payload.results[0]).toMatchObject({
      change: 'old-api',
      cancelled: true,
      fromState: 'planning',
      state: 'cancelled',
    });
    expect(payload.results[0].archivePath).toMatch(/^tspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-old-api$/);
    expect(payload.results[1]).toMatchObject({
      change: 'old-ui',
      cancelled: false,
      status: [expect.objectContaining({ code: 'invalid_change_state' })],
    });
    expect(payload.results[2]).toMatchObject({
      change: 'aborted-job',
      cancelled: true,
      fromState: 'aborted',
      state: 'cancelled',
    });

    await expect(fs.stat(path.join(changesDir, 'old-api'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(changesDir, 'aborted-job'))).rejects.toMatchObject({ code: 'ENOENT' });
    const archivedApi = path.join(root, payload.results[0].archivePath!);
    const archivedMeta = yaml.parse(await fs.readFile(path.join(archivedApi, '.tspec.yaml'), 'utf8')) as {
      id: string;
      slug: string;
      state: string;
      created: string;
    };
    expect(archivedMeta).toMatchObject({
      id: '11111111-1111-4111-8111-111111111101',
      slug: 'old-api',
      state: 'cancelled',
      created: '2026-12-27',
    });
    await expect(fs.stat(path.join(archivedApi, 'proposal.org'))).resolves.toBeDefined();
    await expect(fs.stat(path.join(archivedApi, 'specs', 'demo-cap', 'spec.org'))).resolves.toBeDefined();
    await expect(fs.stat(path.join(archivedApi, 'fsms', 'old-api.mmd'))).resolves.toBeDefined();

    const activeUiMeta = yaml.parse(
      await fs.readFile(path.join(changesDir, 'old-ui', '.tspec.yaml'), 'utf8')
    ) as { state: string };
    expect(activeUiMeta.state).toBe('active');

    expect(await fs.readdir(path.join(root, 'tspec', 'specs'))).toEqual([]);
    expect(await fs.readdir(path.join(root, 'tspec', 'fsms'))).toEqual([]);
  });

  it('rejects terminal states, missing metadata, legacy metadata, duplicates, and existing archive targets without writing', async () => {
    await seedChange(changesDir, 'done-change', '22222222-2222-4222-8222-222222222201', 'completed');
    await seedChange(changesDir, 'already-cancelled', '22222222-2222-4222-8222-222222222202', 'cancelled');
    await seedChange(changesDir, 'colliding-plan', '22222222-2222-4222-8222-222222222203', 'planning');
    await seedChange(changesDir, 'legacy-both', '22222222-2222-4222-8222-222222222204', 'planning');
    await fs.writeFile(path.join(changesDir, 'legacy-both', '.openspec.yaml'), 'schema: spec-driven\n', 'utf8');

    const datePrefix = new Date();
    const ymd = `${datePrefix.getFullYear()}-${String(datePrefix.getMonth() + 1).padStart(2, '0')}-${String(datePrefix.getDate()).padStart(2, '0')}`;
    await fs.mkdir(path.join(archiveDir, `${ymd}-colliding-plan`), { recursive: true });

    const res = await runCLI(
      [
        'change', 'cancel',
        'done-change',
        'already-cancelled',
        'colliding-plan',
        'legacy-both',
        'missing-change',
        '../escape',
        'done-change',
        '--json',
      ],
      { cwd: root }
    );
    expect(res.exitCode).toBe(1);
    const payload = JSON.parse(res.stdout) as {
      results: Array<{ change: string; cancelled: boolean; status: Array<{ code: string }> }>;
    };
    expect(payload.results.map((item) => [item.change, item.status[0]?.code])).toEqual([
      ['done-change', 'invalid_change_state'],
      ['already-cancelled', 'invalid_change_state'],
      ['colliding-plan', 'archive_target_exists'],
      ['legacy-both', 'invalid_change_metadata'],
      ['missing-change', 'change_not_found'],
      ['../escape', 'invalid_change_slug'],
      ['done-change', 'duplicate_change_slug'],
    ]);

    const collidingMeta = yaml.parse(
      await fs.readFile(path.join(changesDir, 'colliding-plan', '.tspec.yaml'), 'utf8')
    ) as { state: string };
    expect(collidingMeta.state).toBe('planning');
  });

  it('prints single-line slug, outcome, and relative archive path in plain text mode', async () => {
    await seedChange(changesDir, 'drop-proto', '33333333-3333-4333-8333-333333333301', 'planning');
    const res = await runCLI(['change', 'cancel', 'drop-proto'], { cwd: root });
    expect(res.exitCode, res.stderr).toBe(0);
    expect(res.stdout.trim()).toMatch(/^drop-proto: cancelled \(tspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-drop-proto\)$/);
  });
});
