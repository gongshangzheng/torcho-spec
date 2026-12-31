import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';

interface FailureStatus {
  code: string;
  message: string;
  fix?: string;
}

describe('retired commands, flags, and consolidated schema entries', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-cli-retirement-'))
    );
    fs.mkdirSync(path.join(tempDir, 'tspec', 'changes', 'demo', 'specs', 'sample'), {
      recursive: true,
    });
    fs.writeFileSync(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    fs.writeFileSync(
      path.join(tempDir, 'tspec', 'changes', 'demo', '.tspec.yaml'),
      'schema: spec-driven-org\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'tspec', 'changes', 'demo', 'proposal.org'),
      '#+TITLE: Proposal\n\n* Why\nValidate retirement contracts.\n\n* What Changes\n- Keep validation clean.\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'tspec', 'changes', 'demo', 'specs', 'sample', 'spec.org'),
      '#+TITLE: Sample Specification Delta\n\n* ADDED Requirements\n\n** Requirement: Sample requirement\nThe system SHALL keep retired commands unregistered.\n\n*** Scenario: Retired command rejected\n- *WHEN* a caller invokes a retired command\n- *THEN* the CLI exits non-zero\n'
    );
  });

  afterEach(() => {
    cleanupTempPath(tempDir);
  });

  it('rejects retired top-level and task commands with migration fixes', async () => {
    const cases = [
      { args: ['task', 'done', 'demo', '--json'], fix: undefined },
      { args: ['new', 'change', 'demo', '--json'], fix: 'tspec change new <name>' },
      { args: ['templates', '--json'], fix: 'tspec schema templates' },
      { args: ['schemas', '--json'], fix: 'tspec schema which --all' },
      { args: ['task', 'current', '--json'], fix: undefined },
      { args: ['task', 'graph', '--json'], fix: undefined },
    ] as const;

    for (const { args, fix } of cases) {
      const result = await runCLI([...args], { cwd: tempDir });
      expect(result.exitCode, `${args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(1);
      expect(result.stderr, args.join(' ')).toBe('');
      const parsed = JSON.parse(result.stdout) as { status: FailureStatus[] };
      expect(parsed.status).toHaveLength(1);
      expect(parsed.status[0]?.code, args.join(' ')).toBe('unknown_command');
      if (fix) {
        expect(parsed.status[0]?.fix, args.join(' ')).toContain(fix);
      }
    }
  }, 60_000);

  it('rejects --full on all 9 retired commands, old instruction flags, and fake spec cache flags', async () => {
    const unknownOptionCases = [
      ['spec', 'show', 'demo', '--full', '--json'],
      ['change', 'show', 'demo', '--full', '--json'],
      ['fsm', 'show', 'demo', '--full', '--json'],
      ['instruction', 'task.dependency', '--full', '--json'],
      ['instruction', 'task.dependency', '--key', 'task.dependency', '--json'],
      ['instruction', 'task.dependency', '--keys', '--json'],
      ['task', 'next', '--change', 'demo', '--full', '--json'],
      ['task', 'tree', '--change', 'demo', '--full', '--json'],
      ['task', 'show', 'demo', '--change', 'demo', '--full', '--json'],
      ['change', 'validate', 'demo', '--full', '--json'],
      ['spec', 'validate', 'demo', '--full', '--json'],
      ['spec', 'validate', 'demo', '--no-cache', '--json'],
    ];

    for (const args of unknownOptionCases) {
      const result = await runCLI(args, { cwd: tempDir });
      expect(result.exitCode, `${args.join(' ')}: ${result.stdout}${result.stderr}`).toBe(1);
      expect(result.stderr, args.join(' ')).toBe('');
      const parsed = JSON.parse(result.stdout) as { status: FailureStatus[] };
      expect(parsed.status).toHaveLength(1);
      expect(parsed.status[0]?.code, args.join(' ')).toBe('unknown_option');
    }
  }, 60_000);

  it('serves merged schema metadata and template mappings without stderr noise and preserves --report full', async () => {
    const schemasResult = await runCLI(['schema', 'which', '--all', '--json'], { cwd: tempDir });
    expect(schemasResult.exitCode, schemasResult.stdout + schemasResult.stderr).toBe(0);
    expect(schemasResult.stderr).toBe('');
    const schemas = JSON.parse(schemasResult.stdout) as Array<{
      name: string;
      source: string;
      path: string;
      shadows: unknown[];
      description: string;
      artifacts: string[];
    }>;
    const orgSchema = schemas.find((entry) => entry.name === 'spec-driven-org');
    expect(orgSchema).toBeDefined();
    expect(orgSchema?.source).toBe('package');
    expect(orgSchema?.path).toContain('spec-driven-org');
    expect(Array.isArray(orgSchema?.shadows)).toBe(true);
    expect(typeof orgSchema?.description).toBe('string');
    expect(orgSchema?.artifacts).toEqual(['proposal', 'specs', 'design', 'fsm', 'tasks']);

    const templatesResult = await runCLI(['schema', 'templates', '--json'], { cwd: tempDir });
    expect(templatesResult.exitCode, templatesResult.stdout + templatesResult.stderr).toBe(0);
    expect(templatesResult.stderr).toBe('');
    const templates = JSON.parse(templatesResult.stdout) as Record<
      string,
      { path: string; source: string }
    >;
    expect(templates.proposal?.source).toBe('package');
    expect(templates.proposal?.path).toMatch(/proposal\.org$/);

    const validateResult = await runCLI(
      ['change', 'validate', '--all', '--report', 'full', '--json'],
      { cwd: tempDir }
    );
    expect(validateResult.exitCode, validateResult.stdout + validateResult.stderr).toBe(0);
    const validated = JSON.parse(validateResult.stdout) as {
      items: Array<{ id: string; valid: boolean }>;
    };
    expect(validated.items.find((item) => item.id === 'demo')?.valid).toBe(true);
  }, 60_000);
});
