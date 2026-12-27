import { describe, it, expect } from 'vitest';
import { Command, Option } from 'commander';

import { isJsonRun } from '../../src/cli/index.js';

/**
 * Reproduce the ways `--json` reaches a command in the real CLI, so a future
 * refactor of the telemetry-notice guard can't silently reintroduce first-run
 * stdout pollution for `store --json` / a leaf that declares the option.
 */
function buildProgram(capture: (command: Command) => void): Command {
  const program = new Command();
  program.name('openspec').exitOverride();
  program.configureOutput({ writeOut: () => {}, writeErr: () => {} });
  program.option('--no-color', 'Disable color output');
  program.hook('preAction', (_thisCommand, actionCommand) => {
    capture(actionCommand);
  });

  // 1. Leaf declares --json (e.g. `tspec status --json`).
  program
    .command('status')
    .option('--json', 'Output as JSON')
    .action(() => {});

  // 2. Permissive bare group that never declares --json and detects it from
  //    residual args (e.g. `tspec store --json`).
  const store = program.command('store');
  store.allowExcessArguments(true);
  store.allowUnknownOption(true);
  store.action(() => {});

  // 3. Parent group declares the option for its own subcommand, so the leaf
  //    reads it through optsWithGlobals. No registered group does this today
  //    (the workset group that did is retired), but the branch stays pinned.
  const group = program.command('group');
  group.addOption(new Option('--json', 'Output as JSON').hideHelp());
  group
    .command('list')
    .option('--json', 'Output as JSON')
    .action(() => {});

  return program;
}

describe('isJsonRun', () => {
  async function actionCommandFor(argv: string[]): Promise<Command> {
    let captured: Command | undefined;
    const program = buildProgram((command) => {
      captured = command;
    });
    await program.parseAsync(['node', 'openspec', ...argv]);
    if (!captured) throw new Error(`no action command captured for: ${argv.join(' ')}`);
    return captured;
  }

  it('detects --json declared on the leaf command', async () => {
    expect(isJsonRun(await actionCommandFor(['status', '--json']))).toBe(true);
  });

  it('detects --json as a residual arg on a permissive bare group', async () => {
    expect(isJsonRun(await actionCommandFor(['store', '--json']))).toBe(true);
  });

  it('detects --json on a parent group placed before the subcommand', async () => {
    expect(isJsonRun(await actionCommandFor(['group', '--json', 'list']))).toBe(true);
  });

  it('detects --json declared on the subcommand leaf', async () => {
    expect(isJsonRun(await actionCommandFor(['group', 'list', '--json']))).toBe(true);
  });

  it('is false when no --json is present', async () => {
    expect(isJsonRun(await actionCommandFor(['status']))).toBe(false);
  });

  it('is false for a bare group with unrelated residual args', async () => {
    expect(isJsonRun(await actionCommandFor(['store', 'bogus']))).toBe(false);
  });
});
