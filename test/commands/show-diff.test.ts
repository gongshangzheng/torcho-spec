import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

describe('tspec spec diff', () => {
  const tspecBin = path.join(process.cwd(), 'bin', 'tspec.js');
  let testDir: string;
  let changesDir: string;
  let specsDir: string;

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-spec-diff-'));
    changesDir = path.join(testDir, 'tspec', 'changes');
    specsDir = path.join(testDir, 'tspec', 'specs');
    await fs.mkdir(changesDir, { recursive: true });
    await fs.mkdir(specsDir, { recursive: true });
    await fs.writeFile(path.join(testDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n');

    await fs.mkdir(path.join(specsDir, 'auth'), { recursive: true });
    await fs.writeFile(
      path.join(specsDir, 'auth', 'spec.md'),
      [
        '# auth Specification',
        '',
        '## Purpose',
        'Authentication spec.',
        '',
        '## Requirements',
        '### Requirement: User login',
        '',
        'The system SHALL allow users to log in with email and password.',
        '',
        '#### Scenario: Valid credentials',
        '- **WHEN** user provides valid email and password',
        '- **THEN** system authenticates the user',
        '',
        '### Requirement: Session management',
        '',
        'The system SHALL manage user sessions.',
        '',
        '#### Scenario: Session timeout',
        '- **WHEN** session is idle for 30 minutes',
        '- **THEN** system expires the session',
        '',
      ].join('\n'),
      'utf-8'
    );

    const changeDir = path.join(changesDir, 'auth-update');
    await fs.mkdir(path.join(changeDir, 'specs', 'auth'), { recursive: true });
    await fs.writeFile(
      path.join(changeDir, 'specs', 'auth', 'spec.md'),
      [
        '## MODIFIED Requirements',
        '',
        '### Requirement: User login',
        '',
        'The system SHALL allow users to log in with email, password, or SSO.',
        '',
        '#### Scenario: Valid credentials',
        '- **WHEN** user provides valid email and password',
        '- **THEN** system authenticates the user',
        '',
        '#### Scenario: SSO login',
        '- **WHEN** user clicks SSO provider',
        '- **THEN** system redirects to SSO flow',
        '',
        '## ADDED Requirements',
        '',
        '### Requirement: Multi-factor authentication',
        '',
        'The system SHALL support MFA via TOTP.',
        '',
        '#### Scenario: MFA setup',
        '- **WHEN** user enables MFA',
        '- **THEN** system generates TOTP secret',
        '',
      ].join('\n'),
      'utf-8'
    );
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  function run(args: string[]) {
    return spawnSync(process.execPath, [tspecBin, ...args], {
      encoding: 'utf-8',
      cwd: testDir,
      env: { ...process.env, NO_COLOR: '1' },
    });
  }

  async function writeDelta(change: string, capability: string, body: string) {
    const dir = path.join(changesDir, change, 'specs', ...capability.split('/'));
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'spec.md'), body, 'utf-8');
  }

  it('rejects retired top-level show --diff command', () => {
    const res = run(['show', 'auth-update', '--type', 'change', '--diff']);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("unknown command 'show'");
  });

  it('renders ADDED and MODIFIED requirement diffs in text and JSON', () => {
    const text = run(['spec', 'diff', 'auth', '--change', 'auth-update']);
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toContain('Spec Diff: auth (change: auth-update)');
    expect(text.stdout).toContain('ADDED: Multi-factor authentication');
    expect(text.stdout).toContain('MODIFIED: User login');
    expect(text.stdout).toContain('-The system SHALL allow users to log in with email and password.');
    expect(text.stdout).toContain('+The system SHALL allow users to log in with email, password, or SSO.');

    const jsonRes = run(['spec', 'diff', 'auth', '--change', 'auth-update', '--json']);
    expect(jsonRes.status, jsonRes.stderr).toBe(0);
    const payload = JSON.parse(jsonRes.stdout);
    expect(payload.capability).toBe('auth');
    expect(payload.change).toBe('auth-update');
    expect(payload.root).toBeTruthy();
    expect(payload.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ operation: 'ADDED', requirementName: 'Multi-factor authentication' }),
        expect.objectContaining({
          operation: 'MODIFIED',
          requirementName: 'User login',
          diff: expect.stringContaining('+The system SHALL allow users to log in with email, password, or SSO.'),
        }),
      ])
    );
  });

  it('reports REMOVED requirements', async () => {
    await writeDelta(
      'drop-sessions',
      'auth',
      [
        '## REMOVED Requirements',
        '',
        '### Requirement: Session management',
        '**Reason**: Replaced by stateless tokens.',
        '',
      ].join('\n')
    );

    const res = run(['spec', 'diff', 'auth', '--change', 'drop-sessions']);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('REMOVED: Session management');
  });

  it('warns on missing main requirement, case/spacing mismatch, and missing main spec', async () => {
    await writeDelta(
      'no-match',
      'auth',
      [
        '## MODIFIED Requirements',
        '',
        '### Requirement: Unknown req',
        'Text.',
        '',
      ].join('\n')
    );
    const noMatch = run(['spec', 'diff', 'auth', '--change', 'no-match']);
    expect(noMatch.status, noMatch.stderr).toBe(0);
    expect(noMatch.stdout).toContain('No matching main requirement found for "Unknown req" in auth');

    await writeDelta(
      'near-miss',
      'auth',
      [
        '## MODIFIED Requirements',
        '',
        '### Requirement: user  login',
        'Updated text.',
        '',
      ].join('\n')
    );
    const nearMiss = JSON.parse(run(['spec', 'diff', 'auth', '--change', 'near-miss', '--json']).stdout);
    expect(nearMiss.changes[0].warning).toContain("Header differs from the main spec's \"User login\"");

    await writeDelta(
      'no-main-spec',
      'billing',
      [
        '## MODIFIED Requirements',
        '',
        '### Requirement: Invoice export',
        'The system SHALL export invoices.',
        '',
      ].join('\n')
    );
    const noMain = JSON.parse(run(['spec', 'diff', 'billing', '--change', 'no-main-spec', '--json']).stdout);
    expect(noMain.changes[0].warning).toContain('No main spec at');
  });

  it('handles nested capabilities, RENAMED requirements, unchanged MODIFIED, and empty deltas', async () => {
    await fs.mkdir(path.join(specsDir, 'platform', 'widgets'), { recursive: true });
    await fs.writeFile(
      path.join(specsDir, 'platform', 'widgets', 'spec.md'),
      '## Purpose\nWidgets.\n\n## Requirements\n\n### Requirement: Render\nThe system SHALL render.\n',
      'utf-8'
    );
    await writeDelta(
      'nested-change',
      'platform/widgets',
      '## MODIFIED Requirements\n\n### Requirement: Render\nThe system SHALL render fast.\n'
    );
    const nested = JSON.parse(run(['spec', 'diff', 'platform/widgets', '--change', 'nested-change', '--json']).stdout);
    expect(nested.changes[0]).toMatchObject({ operation: 'MODIFIED', requirementName: 'Render' });
    expect(nested.changes[0].diff).toContain('+The system SHALL render fast.');

    await writeDelta(
      'rename-change',
      'auth',
      [
        '## RENAMED Requirements',
        '',
        '- FROM: `### Requirement: User login`',
        '- TO: `### Requirement: Account sign-in`',
        '',
        '## MODIFIED Requirements',
        '',
        '### Requirement: Account sign-in',
        'The system SHALL allow users to sign in with email and password.',
        '',
      ].join('\n')
    );
    const renamed = run(['spec', 'diff', 'auth', '--change', 'rename-change']);
    expect(renamed.status, renamed.stderr).toBe(0);
    expect(renamed.stdout).toContain('RENAMED: User login → Account sign-in');
    expect(renamed.stdout).toContain('MODIFIED: Account sign-in');

    await writeDelta(
      'unchanged-mod',
      'auth',
      [
        '## MODIFIED Requirements',
        '',
        '### Requirement: Session management',
        '',
        'The system SHALL manage user sessions.',
        '',
        '#### Scenario: Session timeout',
        '- **WHEN** session is idle for 30 minutes',
        '- **THEN** system expires the session',
        '',
      ].join('\n')
    );
    const unchanged = run(['spec', 'diff', 'auth', '--change', 'unchanged-mod']);
    expect(unchanged.status, unchanged.stderr).toBe(0);
    expect(unchanged.stdout).toContain('(no textual changes)');

    await writeDelta('empty-delta', 'auth', '');
    const empty = run(['spec', 'diff', 'auth', '--change', 'empty-delta']);
    expect(empty.status, empty.stderr).toBe(0);
    expect(empty.stdout).toContain('No requirement changes.');
  });

  it('rejects unavailable and traversing change or capability names', () => {
    for (const args of [
      ['spec', 'diff', 'auth', '--change', '..'],
      ['spec', 'diff', 'auth', '--change', 'missing-change'],
      ['spec', 'diff', '../secret', '--change', 'auth-update'],
      ['spec', 'diff', 'missing-cap', '--change', 'auth-update'],
    ]) {
      const res = run(args);
      expect(res.status, args.join(' ')).not.toBe(0);
      expect(res.stderr).toContain('unavailable');
    }
  });
});
