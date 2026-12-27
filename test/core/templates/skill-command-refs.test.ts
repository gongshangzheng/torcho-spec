import { describe, expect, it } from 'vitest';
import path from 'node:path';
import {
  collectCommandReferenceDiagnostics,
  collectDefaultCommandReferenceSurfaces,
  formatCommandReferenceDiagnostic,
  validateCommandReferences,
} from '../../../src/cli/command-references.js';

const REPOSITORY_ROOT = path.join(__dirname, '..', '..', '..');

describe('model-visible command reference validation', () => {
  it('reports retired or unknown command paths with exact locations', () => {
    const diagnostics = validateCommandReferences({
      file: 'guide.md',
      text: [
        '# Guide',
        '',
        'Run `tspec task done <id>` to finish.',
        'Use `tspec new change <name>` to start.',
      ].join('\n'),
    });

    expect(diagnostics).toMatchObject([
      {
        line: 3,
        column: 17,
        code: 'unknown_command',
        message: "Unknown command 'tspec task done'.",
      },
      {
        line: 4,
        column: 12,
        code: 'unknown_command',
        message: "Unknown command 'tspec new'.",
      },
    ]);
    expect(formatCommandReferenceDiagnostic(diagnostics[0]!)).toBe(
      "guide.md:3:17 [unknown_command] Unknown command 'tspec task done'."
    );
  });

  it('reports --full and other unknown long options at the option column', () => {
    const diagnostics = validateCommandReferences({
      file: 'guide.md',
      text: [
        '# Guide',
        '',
        'Run `tspec task show <id> --full --json`.',
        'Run `tspec task show <id> --bogus --json`.',
      ].join('\n'),
    });

    expect(diagnostics).toMatchObject([
      {
        line: 3,
        column: 27,
        code: 'unknown_option',
        message: expect.stringContaining('--report full'),
      },
      {
        line: 4,
        column: 27,
        code: 'unknown_option',
        message: expect.stringContaining("Unknown option '--bogus'"),
      },
    ]);
  });

  it('rejects bare hc executable commands in model-visible text', () => {
    const diagnostics = validateCommandReferences({
      file: 'guide.md',
      text: [
        '```bash',
        'hc task list',
        '```',
        '',
        'Run `hc task show demo`.',
        'Run hc task remove demo.',
      ].join('\n'),
    });

    expect(diagnostics).toMatchObject([
      { line: 2, column: 1, code: 'bare_hc_command' },
      { line: 5, column: 6, code: 'bare_hc_command' },
      { line: 6, column: 5, code: 'bare_hc_command' },
    ]);
    expect(diagnostics.every((diagnostic) => diagnostic.message.includes("'torcho'"))).toBe(
      true
    );
  });

  it('accepts valid paths, slash alternatives, options, and ordinary prose', () => {
    const diagnostics = validateCommandReferences({
      file: 'guide.md',
      text: [
        'Use `tspec task criterion add/edit --change demo`.',
        'Use `tspec change show demo --artifact specs,fsm --json`.',
        'The tspec CLI helps people. tspec helps people describe software.',
        'Run tspec task next --start --change demo --json.',
      ].join('\n'),
    });

    expect(diagnostics).toEqual([]);
  });

  it('accepts the repository static surfaces with zero diagnostics', () => {
    const surfaces = collectDefaultCommandReferenceSurfaces(REPOSITORY_ROOT);
    const diagnostics = collectCommandReferenceDiagnostics(surfaces);

    expect(surfaces.some((surface) => surface.file === 'skills/tspec/SKILL.md')).toBe(true);
    expect(surfaces.some((surface) => surface.file === 'help:tspec --help')).toBe(true);
    expect(
      surfaces.some((surface) =>
        surface.file.startsWith('rendered:src/core/templates/skill-templates.ts')
      )
    ).toBe(true);
    expect(
      diagnostics.map(formatCommandReferenceDiagnostic),
      diagnostics.map(formatCommandReferenceDiagnostic).join('\n')
    ).toEqual([]);
    expect(diagnostics.filter((diagnostic) => diagnostic.code === 'bare_hc_command')).toEqual(
      []
    );
  });
});
