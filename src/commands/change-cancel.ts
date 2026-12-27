import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as yaml from 'yaml';
import {
  LIFECYCLE_METADATA_FILENAME,
  readChangeLifecycleMetadata,
  type ChangeLifecycleState,
} from '../core/change-metadata/lifecycle.js';
import { writeFileAtomically } from '../core/file-state.js';
import { resolvePlanningDir } from '../core/project-dir.js';
import { resolveRootForCommand, toRootOutput } from '../core/root-selection.js';
import type { StoreDiagnostic } from '../core/store/errors.js';

export interface ChangeCancelOptions {
  json?: boolean;
  store?: string;
}

export type ChangeCancelItemResult =
  | {
      change: string;
      cancelled: true;
      fromState: 'planning' | 'aborted';
      state: 'cancelled';
      archivePath: string;
    }
  | {
      change: string;
      cancelled: false;
      status: StoreDiagnostic[];
    };

const ARCHIVE_DATE_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}-/;
const CANCELLABLE_STATES = new Set<ChangeLifecycleState>(['planning', 'aborted']);

function formatLocalDate(now = new Date()): string {
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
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

function failureResult(change: string, code: string, message: string, fix?: string): ChangeCancelItemResult {
  return {
    change,
    cancelled: false,
    status: [
      {
        severity: 'error',
        code,
        message,
        ...(fix !== undefined ? { fix } : {}),
      },
    ],
  };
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

async function cancelSingleChange(
  rootPath: string,
  changesDir: string,
  archiveDir: string,
  slug: string
): Promise<ChangeCancelItemResult> {
  if (!isValidChangeSlug(slug)) {
    return failureResult(slug, 'invalid_change_slug', `Invalid change slug '${slug}'.`);
  }

  const changeDir = path.join(changesDir, slug);
  if (!(await pathExists(changeDir))) {
    return failureResult(slug, 'change_not_found', `Change '${slug}' not found.`);
  }

  const stat = await fs.lstat(changeDir);
  if (!stat.isDirectory()) {
    return failureResult(slug, 'invalid_change_dir', `'${slug}' is not a change directory.`);
  }

  const metadataStatus = readChangeLifecycleMetadata(changeDir);
  if (metadataStatus.kind === 'missing') {
    return failureResult(
      slug,
      'invalid_change_metadata',
      `Change '${slug}' is missing ${LIFECYCLE_METADATA_FILENAME}.`
    );
  }
  if (metadataStatus.kind === 'invalid') {
    return failureResult(
      slug,
      'invalid_change_metadata',
      `Change '${slug}' has invalid ${LIFECYCLE_METADATA_FILENAME}: ${metadataStatus.problems.join('; ')}`
    );
  }

  const currentState = metadataStatus.metadata.state;
  if (!CANCELLABLE_STATES.has(currentState)) {
    return failureResult(
      slug,
      'invalid_change_state',
      `Cannot cancel change '${slug}' from state '${currentState}'; only 'planning' or 'aborted' changes can be cancelled.`,
      currentState === 'active'
        ? `Abort active change '${slug}' first after stopping execution, then cancel it.`
        : undefined
    );
  }

  const archiveName = ARCHIVE_DATE_PREFIX_PATTERN.test(slug)
    ? slug
    : `${formatLocalDate()}-${slug}`;
  const archivePath = path.join(archiveDir, archiveName);
  if (await pathExists(archivePath)) {
    return failureResult(
      slug,
      'archive_target_exists',
      `Cannot cancel change '${slug}': archive destination '${archiveName}' already exists.`
    );
  }

  const metaPath = path.join(changeDir, LIFECYCLE_METADATA_FILENAME);
  const originalYaml = await fs.readFile(metaPath, 'utf-8');
  const doc = yaml.parseDocument(originalYaml);
  doc.set('state', 'cancelled');
  const nextYaml = doc.toString();

  await fs.mkdir(archiveDir, { recursive: true });
  await writeFileAtomically(metaPath, nextYaml, { mode: 'preserve' });
  try {
    await fs.rename(changeDir, archivePath);
  } catch (error) {
    await writeFileAtomically(metaPath, originalYaml, { mode: 'preserve' });
    throw error;
  }

  const planningDir = resolvePlanningDir({ repoRoot: rootPath });
  const relativeArchivePath = path.posix.join(planningDir, 'changes', 'archive', archiveName);
  return {
    change: slug,
    cancelled: true,
    fromState: currentState as 'planning' | 'aborted',
    state: 'cancelled',
    archivePath: relativeArchivePath,
  };
}

export async function changeCancelCommand(
  slugs: string[],
  options: ChangeCancelOptions = {}
): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
      failurePayload: { results: [], root: null },
    }
  );
  if (!root) {
    return;
  }

  const results: ChangeCancelItemResult[] = [];
  const seen = new Set<string>();
  for (const rawSlug of slugs) {
    const slug = rawSlug.trim();
    if (seen.has(slug)) {
      results.push(
        failureResult(slug, 'duplicate_change_slug', `Duplicate change slug '${slug}' in request.`)
      );
      continue;
    }
    seen.add(slug);
    try {
      results.push(await cancelSingleChange(root.path, root.changesDir, root.archiveDir, slug));
    } catch (error) {
      results.push(
        failureResult(
          slug,
          'cancel_error',
          error instanceof Error ? error.message : String(error)
        )
      );
    }
  }

  const hasFailure = results.some((item) => !item.cancelled);
  if (hasFailure) {
    process.exitCode = 1;
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          results,
          root: toRootOutput(root),
        },
        null,
        2
      )
    );
    return;
  }

  for (const item of results) {
    if (item.cancelled) {
      console.log(`${item.change}: cancelled (${item.archivePath})`);
    } else {
      console.error(`✗ ${item.change}: ${item.status[0]?.message ?? 'cancel failed'}`);
    }
  }
}
