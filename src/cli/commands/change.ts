import { Command } from 'commander';
import { STORE_OPTION_DESCRIPTION } from './root-option.js';
import type { ArchiveOptions } from '../../core/archive.js';
import type { NewChangeOptions } from '../../commands/workflow/index.js';
import { DEFAULT_SCHEMA } from '../../commands/workflow/default-schema.js';
import { WORKFLOW_ROLES } from '../../commands/workflow/role-contract.js';

export interface RegisterChangeCommandHelpers {
  failWithError: (
    error: unknown,
    json?: { enabled: boolean | undefined; payload?: Record<string, unknown>; fallbackCode?: string }
  ) => Promise<void>;
}

export function registerChangeCommand(program: Command, helpers: RegisterChangeCommandHelpers): Command {
  const { failWithError } = helpers;
  const change = program
    .command('change')
    .description('Create and manage torcho-spec changes');

  change
    .command('new <name>')
    .description('Print a clarification prompt or create a new change directory with --clarified')
    .option('--description <org>', 'Org description to add to README.md')
    .option('--goal <org>', 'Optional Org goal metadata to store with the change')
    .option('--schema <name>', `Workflow schema to use (default: ${DEFAULT_SCHEMA})`)
    .option('--artifacts <list>', 'Comma-separated artifact IDs (proposal,specs,design,tasks)')
    .option('--clarified', 'Confirm requirements are clarified and create the change directory (not an authorization bypass)')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (name: string, options: NewChangeOptions) => {
      try {
        const { newChangeCommand } = await import('../../commands/workflow/new-change.js');
        await newChangeCommand(name, options);
      } catch (error) {
        await failWithError(error);
        process.exit(1);
      }
    });

  change
    .command('init <name> <artifact...>')
    .description('Scaffold official artifact templates into an existing change')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (name: string, artifacts: string[], options?: { json?: boolean; store?: string }) => {
      try {
        const { changeInitCommand } = await import('../../commands/workflow/change-init.js');
        await changeInitCommand(name, artifacts, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: name ?? null, schema: null, artifacts: [] },
          fallbackCode: 'change_init_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('list')
    .description('List active and archived changes')
    .option('--archived', 'Show only archived changes')
    .option('--all', 'Show both active and archived changes')
    .option('--state <state>', 'Filter by lifecycle state (planning, active, aborted, completed, cancelled)')
    .option('--sort <order>', 'Sort order: "recent" (default), "name", or "priority"', 'recent')
    .option('--json', 'Output as JSON (for programmatic use)')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (options?: { archived?: boolean; all?: boolean; state?: string; sort?: string; json?: boolean; store?: string }) => {
      try {
        const { listCommand } = await import('../../commands/list.js');
        await listCommand(options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { changes: [], root: null },
          fallbackCode: 'list_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('show <change-name...>')
    .description('Show change state, leaf progress, visible blockers, artifacts, or legal actions')
    .option('--json', 'Output as JSON')
    .option('--actions', 'Show legal actions for each target on demand')
    .option('--artifacts', 'List all visible artifacts in schema order')
    .option('--artifact <id,...>', 'Filter artifacts by comma-separated artifact IDs')
    .option('--detail <key>', 'Read one artifact detail by stable key (requires one --artifact)')
    .option('--role <role>', `Execution role for apply details: ${WORKFLOW_ROLES.join(', ')}`)
    .option('--schema <name>', 'Schema override for artifact or apply details')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (changeNames: string[], options?: { json?: boolean; actions?: boolean; artifacts?: boolean; artifact?: string; detail?: string; role?: string; schema?: string; store?: string }) => {
      try {
        const { ShowCommand } = await import('../../commands/show.js');
        await new ShowCommand().execute(changeNames, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { changes: [], root: null },
          fallbackCode: 'show_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('quick <name>')
    .description('Create a minimal quick change or apply an existing quick change')
    .option('--summary <org>', 'Org summary for the minimal proposal')
    .option('--spec <capability>', 'Create an optional delta spec skeleton', (value: string, previous: string[]) => [...previous, value], [])
    .option('--fsm <slug[=lifecycle]>', 'Use a baseline FSM or create a new FSM with terminating|persistent', (value: string, previous: string[]) => [...previous, value], [])
    .option('--apply', 'Apply validation, sync (when needed), and archive for an existing quick change')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (name: string | undefined, options?: { summary?: string; spec?: string[]; fsm?: string[]; apply?: boolean; json?: boolean; store?: string }) => {
      try {
        const { changeQuickCommand } = await import('../../commands/change-quick.js');
        await changeQuickCommand(name, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: null, artifacts: [], skipSpecs: false, applied: false, sync: null, archive: null, root: null },
          fallbackCode: 'quick_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('activate <slug>')
    .description('Activate a validated planning change with a non-empty task tree')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slug: string, options?: { json?: boolean; store?: string }) => {
      try {
        const { changeActivateCommand } = await import('../../commands/change-lifecycle.js');
        await changeActivateCommand(slug, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: null, state: null, root: null },
          fallbackCode: 'activate_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('abort <slug>')
    .description('Abort an active change in place after confirming no tasks are executing')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slug: string, options?: { json?: boolean; store?: string }) => {
      try {
        const { changeAbortCommand } = await import('../../commands/change-lifecycle.js');
        await changeAbortCommand(slug, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: null, state: null, root: null },
          fallbackCode: 'abort_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('reopen <slug>')
    .description('Reopen an aborted change back to active after rechecking dependencies and validation')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slug: string, options?: { json?: boolean; store?: string }) => {
      try {
        const { changeReopenCommand } = await import('../../commands/change-lifecycle.js');
        await changeReopenCommand(slug, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: null, state: null, root: null },
          fallbackCode: 'reopen_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('cancel <slug...>')
    .description('Cancel planning or aborted changes and move them to archive without publishing specs or FSMs')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slugs: string[], options?: { json?: boolean; store?: string }) => {
      try {
        const { changeCancelCommand } = await import('../../commands/change-cancel.js');
        await changeCancelCommand(slugs, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { results: [], root: null },
          fallbackCode: 'cancel_error',
        });
        process.exitCode = 1;
      }
    });

  const dependency = change
    .command('dependency')
    .description('List and edit change depends_on relationships');

  dependency
    .command('list <slug>')
    .description('List declared dependencies of a change')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slug: string, options?: { json?: boolean; store?: string; cwd?: string }) => {
      try {
        const { changeDependencyListCommand } = await import('../../commands/change-dependency.js');
        await changeDependencyListCommand(slug, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: slug, dependencies: [], root: null },
          fallbackCode: 'change_dependency_error',
        });
        process.exitCode = 1;
      }
    });

  dependency
    .command('add <slug> <dep...>')
    .description('Add one or more dependency slugs or UUIDs to a change')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slug: string, deps: string[], options?: { json?: boolean; store?: string; cwd?: string }) => {
      try {
        const { changeDependencyAddCommand } = await import('../../commands/change-dependency.js');
        await changeDependencyAddCommand(slug, deps, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: slug, dependencies: [], root: null },
          fallbackCode: 'change_dependency_error',
        });
        process.exitCode = 1;
      }
    });

  dependency
    .command('remove <slug> <dep...>')
    .description('Remove one or more dependency slugs or UUIDs from a change')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slug: string, deps: string[], options?: { json?: boolean; store?: string; cwd?: string }) => {
      try {
        const { changeDependencyRemoveCommand } = await import('../../commands/change-dependency.js');
        await changeDependencyRemoveCommand(slug, deps, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: slug, dependencies: [], root: null },
          fallbackCode: 'change_dependency_error',
        });
        process.exitCode = 1;
      }
    });

  dependency
    .command('set <slug> [dep...]')
    .description('Replace all declared dependencies of a change (or pass --clear)')
    .option('--clear', 'Remove all declared dependencies')
    .option('--json', 'Output as JSON')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (slug: string, deps: string[], options?: { clear?: boolean; json?: boolean; store?: string; cwd?: string }) => {
      try {
        const { changeDependencySetCommand } = await import('../../commands/change-dependency.js');
        await changeDependencySetCommand(slug, deps, options ?? {});
      } catch (error) {
        await failWithError(error, {
          enabled: options?.json,
          payload: { change: slug, dependencies: [], root: null },
          fallbackCode: 'change_dependency_error',
        });
        process.exitCode = 1;
      }
    });

  change
    .command('validate [change-name]')
    .description('Validate change proposals')
    .option('--all', 'Validate all active changes')
    .option('--archived', 'Validate that archived changes have all tasks completed (for pre-commit linting)')
    .option('--report <full|findings>', 'Select bulk report content: full|findings; combine with --json for JSON')
    .option('--strict', 'Enable strict validation mode')
    .option('--no-cache', 'Bypass incremental validation cache and run all applicable checkers')
    .option('--json', 'Output validation results as JSON')
    .option('--concurrency <n>', 'Max concurrent validations (defaults to env TSPEC_CONCURRENCY or 6)')
    .option('--no-interactive', 'Disable interactive prompts')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (changeName?: string, options?: { all?: boolean; archived?: boolean; report?: string; strict?: boolean; cache?: boolean; json?: boolean; noInteractive?: boolean; concurrency?: string; store?: string }) => {
      try {
        const { ValidateCommand } = await import('../../commands/validate.js');
        await new ValidateCommand().execute(changeName, {
          domain: 'change',
          changes: options?.all,
          archived: options?.archived,
          report: options?.report,
          strict: options?.strict,
          noCache: options?.cache === false,
          json: options?.json,
          noInteractive: options?.noInteractive,
          concurrency: options?.concurrency,
          store: options?.store,
        });
      } catch (error) {
        await failWithError(error, { enabled: options?.json, fallbackCode: 'validate_error' });
        process.exitCode = 1;
      }
    });

  change
    .command('archive [change-name]')
    .description('Archive a completed change and update main specs')
    .option('-y, --yes', 'Skip confirmation prompts')
    .option('--skip-specs', 'Skip spec update operations (useful for infrastructure, tooling, or doc-only changes)')
    .option('--no-validate', 'Skip validation (not recommended, requires confirmation)')
    .option('--json', 'Output as JSON (non-interactive)')
    .option('--store <id>', STORE_OPTION_DESCRIPTION)
    .action(async (changeName?: string, options?: ArchiveOptions & { cwd?: string }) => {
      try {
        if (options?.cwd !== undefined) {
          const { resolveOpenSpecRoot } = await import('../../core/root-selection.js');
          try {
            await resolveOpenSpecRoot({
              startPath: options.cwd,
              allowImplicitRoot: false,
              ...(options.store !== undefined ? { store: options.store } : {}),
            });
          } catch (error) {
            await failWithError(error, {
              enabled: options.json,
              payload: { archive: null },
              fallbackCode: 'archive_error',
            });
            process.exitCode = 1;
            return;
          }
        }
        const { ArchiveCommand } = await import('../../core/archive.js');
        const archiveCommand = new ArchiveCommand();
        await archiveCommand.execute(changeName, options);
      } catch (error) {
        await failWithError(error);
        process.exit(1);
      }
    });

  return change;
}
