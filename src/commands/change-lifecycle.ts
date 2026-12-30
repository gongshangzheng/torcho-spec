import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as yaml from 'yaml';
import {
  LIFECYCLE_METADATA_FILENAME,
  buildChangeSnapshot,
  readChangeLifecycleMetadata,
  resolveDependency,
  type ChangeLifecycleState,
  type ChangeSnapshotInput,
} from '../core/change-metadata/lifecycle.js';
import { writeFileAtomically } from '../core/file-state.js';
import { evaluateOrgTaskExecution } from '../core/org-task-execution.js';
import { parseOrgTasksDocument } from '../core/parsers/org-tasks.js';
import {
  resolveRootForCommand,
  toRootOutput,
  withStoreFlag,
} from '../core/root-selection.js';
import { Validator } from '../core/validation/validator.js';
import {
  mainSpecFormat,
  resolveSchemaArtifactFormat,
} from '../utils/change-utils.js';
import { resolveSchemaForChange } from '../utils/change-metadata.js';
import { asStatus } from './shared-output.js';

export interface ChangeLifecycleCommandOptions {
  json?: boolean;
  store?: string;
}

class ChangeLifecycleError extends Error {
  readonly code: string;
  readonly fix?: string;

  constructor(code: string, message: string, fix?: string) {
    super(message);
    this.name = 'ChangeLifecycleError';
    this.code = code;
    this.fix = fix;
  }
}

function isValidChangeSlug(slug: string): boolean {
  return (
    slug.length > 0 &&
    slug !== '.' &&
    slug !== '..' &&
    slug !== 'archive' &&
    !slug.startsWith('.') &&
    !slug.includes('/') &&
    !slug.includes('\\')
  );
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function listChildDirectories(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => path.join(dir, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function loadSnapshotInputs(changesDir: string, archiveDir: string): Promise<{
  inputs: ChangeSnapshotInput[];
  activeCount: number;
}> {
  const activeDirs = (await listChildDirectories(changesDir)).filter(
    (dir) => path.basename(dir) !== 'archive'
  );
  const archivedDirs = await listChildDirectories(archiveDir);
  const inputs: ChangeSnapshotInput[] = [];
  let activeCount = 0;
  for (const changeDir of activeDirs) {
    const status = readChangeLifecycleMetadata(changeDir);
    if (status.kind === 'valid' && status.metadata.state === 'active') {
      activeCount++;
    }
    inputs.push({ changeDir, status });
  }
  for (const changeDir of archivedDirs) {
    inputs.push({ changeDir, status: readChangeLifecycleMetadata(changeDir) });
  }
  return { inputs, activeCount };
}

function assertDependenciesSatisfied(
  slug: string,
  dependsOn: readonly string[] | undefined,
  inputs: ChangeSnapshotInput[]
): void {
  if (!dependsOn || dependsOn.length === 0) return;
  const snapshot = buildChangeSnapshot(inputs);
  const blockers: string[] = [];
  for (const depId of dependsOn) {
    const outcome = resolveDependency(snapshot, depId);
    if (outcome.kind === 'dangling') {
      blockers.push(`missing upstream '${depId}'`);
    } else if (outcome.kind === 'conflict') {
      blockers.push(`conflicting upstream '${depId}'`);
    } else if (outcome.kind === 'blocked') {
      blockers.push(`upstream '${outcome.upstream.slug}' is '${outcome.upstream.state}' (expected 'completed')`);
    }
  }
  if (blockers.length > 0) {
    throw new ChangeLifecycleError(
      'unsatisfied_change_dependency',
      `Change '${slug}' has unsatisfied dependencies: ${blockers.join('; ')}.`
    );
  }
}

async function assertStrictPlanValid(
  rootPath: string,
  specsDir: string,
  changeDir: string,
  slug: string,
  requireNonEmptyTaskTree: boolean
): Promise<void> {
  let format: 'markdown' | 'org';
  try {
    const schemaName = resolveSchemaForChange(changeDir, undefined, rootPath);
    format = resolveSchemaArtifactFormat(schemaName, rootPath);
  } catch (error) {
    throw new ChangeLifecycleError(
      'invalid_change_schema',
      `Change '${slug}' schema could not be resolved: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  const validator = new Validator(true);
  const report = await validator.validateChangeDeltaSpecs(changeDir, {
    mainSpecsDir: format === mainSpecFormat(rootPath) ? specsDir : undefined,
    projectRoot: rootPath,
    format,
    noCache: true,
    checkOrgMarkup: true,
  });
  const errors = report.issues.filter((issue) => issue.level === 'ERROR');
  if (!report.valid || errors.length > 0) {
    const summary = errors
      .slice(0, 3)
      .map((issue) => issue.message)
      .join('; ');
    throw new ChangeLifecycleError(
      'change_validation_failed',
      `Change '${slug}' failed strict validation: ${summary || 'validation failed'}.`,
      `Run \`tspec change validate ${slug} --strict --no-cache\` to inspect all findings.`
    );
  }

  if (requireNonEmptyTaskTree && format === 'org') {
    const tasksPath = path.join(changeDir, 'tasks.org');
    if (!(await pathExists(tasksPath))) {
      throw new ChangeLifecycleError(
        'missing_tasks',
        `Cannot activate change '${slug}': tasks.org is missing.`
      );
    }
    const raw = await fs.readFile(tasksPath, 'utf-8');
    let graph;
    try {
      const doc = parseOrgTasksDocument(raw, tasksPath);
      graph = evaluateOrgTaskExecution(doc);
    } catch (error) {
      throw new ChangeLifecycleError(
        'invalid_tasks',
        `Cannot activate change '${slug}': invalid tasks.org (${error instanceof Error ? error.message : String(error)}).`
      );
    }
    const hasLeaf = graph.nodes.some((node) => node.role === 'leaf');
    if (!hasLeaf) {
      throw new ChangeLifecycleError(
        'empty_task_tree',
        `Cannot activate change '${slug}': tasks.org must declare at least one leaf task.`
      );
    }
  }
}

async function assertExecutionStopped(changeDir: string, slug: string): Promise<void> {
  const tasksPath = path.join(changeDir, 'tasks.org');
  if (!(await pathExists(tasksPath))) return;
  const raw = await fs.readFile(tasksPath, 'utf-8');
  let doc;
  let graph;
  try {
    doc = parseOrgTasksDocument(raw, tasksPath);
    graph = evaluateOrgTaskExecution(doc);
  } catch (error) {
    throw new ChangeLifecycleError(
      'invalid_tasks',
      `Cannot verify execution stopped for change '${slug}': invalid tasks.org (${error instanceof Error ? error.message : String(error)}).`
    );
  }
  const handleById = new Map(doc.tasks.map(({ task }) => [task.id, task.handle]));
  const running = graph.nodes
    .filter((node) => node.role === 'leaf' && node.state === 'DOING')
    .map((node) => handleById.get(node.taskId) ?? node.taskId);
  if (running.length > 0) {
    throw new ChangeLifecycleError(
      'execution_not_stopped',
      `Cannot abort change '${slug}': leaf task(s) still executing (DOING): ${running.join(', ')}.`,
      'Stop and unstart executing tasks before aborting this change.'
    );
  }
}

async function runLifecycleTransition(
  slug: string,
  config: {
    action: 'activate' | 'abort' | 'reopen';
    fromState: ChangeLifecycleState;
    toState: ChangeLifecycleState;
    fallbackCode: string;
    guard?: (args: {
      rootPath: string;
      specsDir: string;
      changeDir: string;
      slug: string;
      dependsOn: readonly string[] | undefined;
      inputs: ChangeSnapshotInput[];
    }) => Promise<void>;
  },
  options: ChangeLifecycleCommandOptions
): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
      failurePayload: { change: null, state: null, root: null },
    }
  );
  if (!root) return;

  try {
    if (!isValidChangeSlug(slug)) {
      throw new ChangeLifecycleError('invalid_change_slug', `Invalid change slug '${slug}'.`);
    }
    const changeDir = path.join(root.changesDir, slug);
    if (!(await pathExists(changeDir))) {
      throw new ChangeLifecycleError('change_not_found', `Change '${slug}' not found.`);
    }
    const stat = await fs.lstat(changeDir);
    if (!stat.isDirectory()) {
      throw new ChangeLifecycleError('invalid_change_dir', `'${slug}' is not a change directory.`);
    }

    const metadataStatus = readChangeLifecycleMetadata(changeDir);
    if (metadataStatus.kind === 'missing') {
      throw new ChangeLifecycleError(
        'invalid_change_metadata',
        `Change '${slug}' is missing ${LIFECYCLE_METADATA_FILENAME}.`
      );
    }
    if (metadataStatus.kind === 'invalid') {
      throw new ChangeLifecycleError(
        'invalid_change_metadata',
        `Change '${slug}' has invalid ${LIFECYCLE_METADATA_FILENAME}: ${metadataStatus.problems.join('; ')}`
      );
    }

    const currentState = metadataStatus.metadata.state;
    if (currentState !== config.fromState) {
      throw new ChangeLifecycleError(
        'invalid_change_state',
        `Cannot ${config.action} change '${slug}' from state '${currentState}'; expected '${config.fromState}'.`
      );
    }

    const { inputs, activeCount: activeBefore } = await loadSnapshotInputs(root.changesDir, root.archiveDir);
    if (config.guard) {
      await config.guard({
        rootPath: root.path,
        specsDir: root.specsDir,
        changeDir,
        slug,
        dependsOn: metadataStatus.metadata.depends_on,
        inputs,
      });
    }

    const metaPath = path.join(changeDir, LIFECYCLE_METADATA_FILENAME);
    const originalYaml = await fs.readFile(metaPath, 'utf-8');
    const doc = yaml.parseDocument(originalYaml);
    doc.set('state', config.toState);
    await writeFileAtomically(metaPath, doc.toString(), { mode: 'preserve' });

    const activeAfter =
      config.toState === 'active' && currentState !== 'active'
        ? activeBefore + 1
        : currentState === 'active' && config.toState !== 'active'
          ? activeBefore - 1
          : activeBefore;
    const changes =
      activeBefore !== activeAfter
        ? { active: { before: activeBefore, after: activeAfter } }
        : undefined;
    const next =
      config.action === 'activate'
        ? withStoreFlag(root, `tspec task next --start --change ${slug} --json`)
        : undefined;

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change: slug,
            action: config.action,
            fromState: currentState,
            state: config.toState,
            ...(changes ? { changes } : {}),
            ...(next !== undefined ? { next } : {}),
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }

    console.log(`${slug}: ${currentState} → ${config.toState}`);
    if (changes) {
      console.log(`Active changes: ${changes.active.before} → ${changes.active.after}`);
    }
    if (next !== undefined) {
      console.log(`Next: ${next}`);
    }
  } catch (error) {
    process.exitCode = 1;
    const diagnostic =
      error instanceof ChangeLifecycleError
        ? {
            severity: 'error' as const,
            code: error.code,
            message: error.message,
            ...(error.fix !== undefined ? { fix: error.fix } : {}),
          }
        : asStatus(error, config.fallbackCode);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change: slug,
            state: null,
            root: toRootOutput(root),
            status: [diagnostic],
          },
          null,
          2
        )
      );
      return;
    }
    console.error(`Error: ${diagnostic.message}`);
    if (diagnostic.fix) console.error(`Fix: ${diagnostic.fix}`);
  }
}

export async function changeActivateCommand(
  slug: string,
  options: ChangeLifecycleCommandOptions = {}
): Promise<void> {
  await runLifecycleTransition(
    slug.trim(),
    {
      action: 'activate',
      fromState: 'planning',
      toState: 'active',
      fallbackCode: 'activate_error',
      guard: async ({ rootPath, specsDir, changeDir, slug: targetSlug, dependsOn, inputs }) => {
        assertDependenciesSatisfied(targetSlug, dependsOn, inputs);
        await assertStrictPlanValid(rootPath, specsDir, changeDir, targetSlug, true);
      },
    },
    options
  );
}

export async function changeAbortCommand(
  slug: string,
  options: ChangeLifecycleCommandOptions = {}
): Promise<void> {
  await runLifecycleTransition(
    slug.trim(),
    {
      action: 'abort',
      fromState: 'active',
      toState: 'aborted',
      fallbackCode: 'abort_error',
      guard: async ({ changeDir, slug: targetSlug }) => {
        await assertExecutionStopped(changeDir, targetSlug);
      },
    },
    options
  );
}

export async function changeReopenCommand(
  slug: string,
  options: ChangeLifecycleCommandOptions = {}
): Promise<void> {
  await runLifecycleTransition(
    slug.trim(),
    {
      action: 'reopen',
      fromState: 'aborted',
      toState: 'active',
      fallbackCode: 'reopen_error',
      guard: async ({ rootPath, specsDir, changeDir, slug: targetSlug, dependsOn, inputs }) => {
        assertDependenciesSatisfied(targetSlug, dependsOn, inputs);
        await assertStrictPlanValid(rootPath, specsDir, changeDir, targetSlug, false);
      },
    },
    options
  );
}
