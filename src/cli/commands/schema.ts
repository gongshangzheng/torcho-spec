import { Command } from 'commander';
import { DEFAULT_SCHEMA } from '../../commands/workflow/default-schema.js';
import type { TemplatesOptions } from '../../commands/workflow/templates.js';
import { STORE_OPTION_DESCRIPTION } from './root-option.js';

interface RegisterSchemaCommandOptions {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

/**
 * Register the schema command and all its subcommands.
 */
export function registerSchemaCommand(
  program: Command,
  options: RegisterSchemaCommandOptions
): void {
  const schemaCmd = program
    .command('schema')
    .description('Manage workflow schemas [experimental]');

  // Experimental warning (suppressed on --json runs to keep machine output clean)
  schemaCmd.hook('preAction', (_thisCommand, actionCommand) => {
    if (!actionCommand.optsWithGlobals().json) {
      console.error('Note: Schema commands are experimental and may change.');
    }
  });

  // schema which
  schemaCmd
    .command('which [name]')
    .description('Show where a schema resolves from')
    .option('--json', 'Output as JSON')
    .option('--all', 'List all schemas with their resolution sources')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (name?: string, commandOptions?: { json?: boolean; all?: boolean; store?: string }) => {
      const { schemaWhichCommand } = await import('../../commands/schema.js');
      await schemaWhichCommand(name, commandOptions);
    });

  // schema templates
  schemaCmd
    .command('templates')
    .description('Show resolved template paths for all artifacts in a schema')
    .option('--schema <name>', `Schema to use (default: ${DEFAULT_SCHEMA})`)
    .option('--json', 'Output as JSON mapping artifact IDs to template paths')
    .action(async (commandOptions: TemplatesOptions) => {
      try {
        const { templatesCommand } = await import('../../commands/workflow/templates.js');
        await templatesCommand(commandOptions);
      } catch (error) {
        await options.failWithError(error, {
          enabled: commandOptions.json,
          fallbackCode: 'schema_error',
        });
        process.exitCode = 1;
      }
    });

  // schema validate
  schemaCmd
    .command('validate [name]')
    .description('Validate a schema structure and templates')
    .option('--json', 'Output as JSON')
    .option('--verbose', 'Show detailed validation steps')
    .action(async (name?: string, options?: { json?: boolean; verbose?: boolean }) => {
      const { schemaValidateCommand } = await import('../../commands/schema.js');
      await schemaValidateCommand(name, options);
    });

  // schema fork
  schemaCmd
    .command('fork <source> [name]')
    .description('Copy an existing schema to project for customization')
    .option('--json', 'Output as JSON')
    .option('--force', 'Overwrite existing destination')
    .action(async (source: string, name?: string, options?: { json?: boolean; force?: boolean }) => {
      const { schemaForkCommand } = await import('../../commands/schema.js');
      await schemaForkCommand(source, name, options);
    });

  // schema init
  schemaCmd
    .command('init <name>')
    .description('Create a new project-local schema')
    .option('--json', 'Output as JSON')
    .option('--description <text>', 'Schema description')
    .option('--artifacts <list>', 'Comma-separated artifact IDs (proposal,specs,design,tasks)')
    .option('--default', 'Set as project default schema')
    .option('--no-default', 'Do not prompt to set as default')
    .option('--force', 'Overwrite existing schema')
    .action(async (
      name: string,
      options?: {
        json?: boolean;
        description?: string;
        artifacts?: string;
        default?: boolean;
        force?: boolean;
      }
    ) => {
      const { schemaInitCommand } = await import('../../commands/schema.js');
      await schemaInitCommand(name, options);
    });
}
