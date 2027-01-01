import type { Command } from 'commander';

import type { InstructionOptions } from '../../commands/instruction-pages.js';
import { STORE_OPTION_DESCRIPTION } from './root-option.js';

interface RegisterCommandsOptions {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

export function registerInstructionCommand(
  program: Command,
  options: RegisterCommandsOptions
): void {
  program
    .command('instruction [id]')
    .description('Read an instruction page or list direct children')
    .option('--list', 'List direct children of the instruction ID')
    .option('--prefix <prefix>', 'Select a dotted directory or filter file paths')
    .option('--files', 'List relative instruction file paths')
    .option('--content', 'Print the full Markdown body instead of the summary')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (id: string | undefined, commandOptions: InstructionOptions) => {
      try {
        const { instructionCommand } = await import('../../commands/instruction-pages.js');
        await instructionCommand(id, commandOptions);
      } catch (error) {
        await options.failWithError(error, {
          enabled: commandOptions.json,
          fallbackCode: 'instruction_error',
        });
        process.exit(1);
      }
    });
}
