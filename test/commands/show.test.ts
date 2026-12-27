import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

describe('change show and spec show commands', () => {
  const projectRoot = process.cwd();
  const tspecBin = path.join(projectRoot, 'bin', 'tspec.js');
  let testDir: string;
  let changesDir: string;
  let specsDir: string;

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-show-command-'));
    changesDir = path.join(testDir, 'tspec', 'changes');
    specsDir = path.join(testDir, 'tspec', 'specs');
    await fs.mkdir(changesDir, { recursive: true });
    await fs.mkdir(specsDir, { recursive: true });
    await fs.writeFile(path.join(testDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n');

    const demoDir = path.join(changesDir, 'demo');
    await fs.mkdir(demoDir, { recursive: true });
    await fs.writeFile(
      path.join(demoDir, '.tspec.yaml'),
      [
        'schema: spec-driven',
        'id: 11111111-1111-4111-8111-111111111111',
        'slug: demo',
        'state: active',
        'created: 2026-12-27',
        '',
      ].join('\n'),
      'utf-8'
    );
    await fs.writeFile(
      path.join(demoDir, 'proposal.md'),
      '# Change: Demo\n\n## Why\nBecause reasons.\n\n## What Changes\n- **auth:** Add requirement\n',
      'utf-8'
    );

    await fs.mkdir(path.join(specsDir, 'auth'), { recursive: true });
    await fs.writeFile(
      path.join(specsDir, 'auth', 'spec.md'),
      [
        '## Purpose',
        'Auth spec.',
        '',
        '## Requirements',
        '',
        '### Requirement: User Authentication',
        'The system SHALL authenticate users.',
        '',
        '#### Scenario: Valid login',
        '- **WHEN** credentials are valid',
        '- **THEN** authentication succeeds',
        '',
      ].join('\n'),
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  function run(args: string[], env: NodeJS.ProcessEnv = {}) {
    return spawnSync(process.execPath, [tspecBin, ...args], {
      encoding: 'utf-8',
      cwd: testDir,
      env: { ...process.env, NO_COLOR: '1', OPEN_SPEC_INTERACTIVE: '0', ...env },
    });
  }

  it('rejects retired top-level show command', () => {
    const res = run(['show', 'demo']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("unknown command 'show'");
  });

  it('shows change summary as JSON and text', () => {
    const jsonRes = run(['change', 'show', 'demo', '--json']);
    expect(jsonRes.status, jsonRes.stderr).toBe(0);
    const payload = JSON.parse(jsonRes.stdout);
    expect(payload.changes).toHaveLength(1);
    expect(payload.changes[0]).toMatchObject({
      change: 'demo',
      state: 'active',
    });
    expect(Array.isArray(payload.changes[0].dependencies)).toBe(true);
    expect(Array.isArray(payload.changes[0].taskIssues)).toBe(true);
    expect(payload.root).toBeTruthy();

    const textRes = run(['change', 'show', 'demo']);
    expect(textRes.status, textRes.stderr).toBe(0);
    expect(textRes.stdout).toContain('demo');
    expect(textRes.stdout).toContain('active');
  });

  it('supports --artifacts and --actions on change show and rejects --artifacts with --artifact', () => {
    const artifactsRes = run(['change', 'show', 'demo', '--artifacts', '--json']);
    expect(artifactsRes.status, artifactsRes.stderr).toBe(0);
    const artifactsPayload = JSON.parse(artifactsRes.stdout);
    expect(Array.isArray(artifactsPayload.changes[0].artifacts)).toBe(true);

    const actionsRes = run(['change', 'show', 'demo', '--actions', '--json']);
    expect(actionsRes.status, actionsRes.stderr).toBe(0);
    const actionsPayload = JSON.parse(actionsRes.stdout);
    expect(Array.isArray(actionsPayload.changes[0].actions)).toBe(true);

    const conflictRes = run(['change', 'show', 'demo', '--artifacts', '--artifact', 'proposal', '--json']);
    expect(conflictRes.status).not.toBe(0);
    expect(conflictRes.stdout).toContain('mutually exclusive');
  });

  it('rejects unknown and traversing change slugs', () => {
    const missingRes = run(['change', 'show', 'missing-change']);
    expect(missingRes.status).not.toBe(0);
    expect(missingRes.stderr).toContain("Change 'missing-change' is unavailable in this planning root.");

    const traversalRes = run(['change', 'show', '..']);
    expect(traversalRes.status).not.toBe(0);
    expect(traversalRes.stderr).toContain("Change '..' is unavailable in this planning root.");
  });

  it('requires <spec-id> for spec show when non-interactive', () => {
    const res = run(['spec', 'show']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('Missing required argument <spec-id>');
  });

  it('lists spec requirements in JSON and text', () => {
    const jsonRes = run(['spec', 'show', 'auth', '--json']);
    expect(jsonRes.status, jsonRes.stderr).toBe(0);
    const payload = JSON.parse(jsonRes.stdout);
    expect(payload).toMatchObject({
      id: 'auth',
      requirementCount: 1,
      requirements: ['User Authentication'],
    });
    expect(payload.root).toBeTruthy();

    const textRes = run(['spec', 'show', 'auth']);
    expect(textRes.status, textRes.stderr).toBe(0);
    expect(textRes.stdout).toContain('Spec: auth');
    expect(textRes.stdout).toContain('User Authentication');
  });

  it('expands a single requirement with --req and reports missing requirements', () => {
    const jsonRes = run(['spec', 'show', 'auth', '--req', 'User Authentication', '--json']);
    expect(jsonRes.status, jsonRes.stderr).toBe(0);
    const payload = JSON.parse(jsonRes.stdout);
    expect(payload.requirementCount).toBe(1);
    expect(payload.requirements[0]).toMatchObject({ name: 'User Authentication' });
    expect(payload.requirements[0].scenarios).toHaveLength(1);

    const textRes = run(['spec', 'show', 'auth', '--req', 'User Authentication']);
    expect(textRes.status, textRes.stderr).toBe(0);
    expect(textRes.stdout).toContain('Requirement: User Authentication');
    expect(textRes.stdout).toContain('Scenario: Valid login');

    const missRes = run(['spec', 'show', 'auth', '--req', 'Nonexistent']);
    expect(missRes.status).not.toBe(0);
    expect(missRes.stderr).toContain("Requirement 'Nonexistent' not found");
  });

  it('rejects path traversal on spec show', async () => {
    await fs.mkdir(path.join(testDir, 'secret'), { recursive: true });
    await fs.writeFile(path.join(testDir, 'secret', 'spec.md'), '## Purpose\nSecret\n', 'utf-8');

    const res = run(['spec', 'show', '../../secret']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain('outside the allowed directory');
  });
});
