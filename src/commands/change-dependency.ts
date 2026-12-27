import { promises as fs } from 'node:fs';
import path from 'node:path';
import * as yaml from 'yaml';
import {
  buildChangeSnapshot,
  canonicalId,
  isUuid,
  LIFECYCLE_METADATA_FILENAME,
  readChangeLifecycleMetadata,
  resolveDependency,
  type ChangeLifecycleMetadataStatus,
  type ChangeLifecycleState,
  type ChangeSnapshot,
  type ChangeSnapshotEntry,
} from '../core/change-metadata/lifecycle.js';
import { isNodeErrorCode, writeFileAtomically } from '../core/file-state.js';
import {
  resolveRootForCommand,
  toRootOutput,
  type ResolvedOpenSpecRoot,
} from '../core/root-selection.js';
import type { StoreDiagnostic } from '../core/store/errors.js';
import { getAvailableChanges } from './workflow/shared.js';

export interface ChangeDependencyOptions {
  json?: boolean;
  store?: string;
  cwd?: string;
}

export interface ChangeDependencySetOptions extends ChangeDependencyOptions {
  clear?: boolean;
}

export interface ChangeDependencyEntry {
  id: string;
  slug: string | null;
  state: ChangeLifecycleState | null;
  status: 'satisfied' | 'blocked' | 'dangling' | 'conflict';
}

interface ChangeLifecycleContext {
  snapshot: ChangeSnapshot;
  statusesByDir: Map<string, ChangeLifecycleMetadataStatus>;
  liveDirs: Set<string>;
}

class ChangeDependencyError extends Error {
  readonly code: string;
  readonly fix?: string;

  constructor(code: string, message: string, fix?: string) {
    super(message);
    this.name = 'ChangeDependencyError';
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

async function listArchiveDirNames(archiveDir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(archiveDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if (isNodeErrorCode(error, 'ENOENT')) return [];
    throw error;
  }
}

async function loadLifecycleContext(root: ResolvedOpenSpecRoot): Promise<ChangeLifecycleContext> {
  const [liveNames, archiveNames] = await Promise.all([
    getAvailableChanges(root.path, root.changesDir),
    listArchiveDirNames(root.archiveDir),
  ]);
  const liveInputs = liveNames.map((name) => {
    const changeDir = path.join(root.changesDir, name);
    return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
  });
  const archivedInputs = archiveNames.map((name) => {
    const changeDir = path.join(root.archiveDir, name);
    return { changeDir, status: readChangeLifecycleMetadata(changeDir) };
  });
  const allInputs = [...liveInputs, ...archivedInputs];
  return {
    snapshot: buildChangeSnapshot(allInputs),
    statusesByDir: new Map(allInputs.map(({ changeDir, status }) => [changeDir, status])),
    liveDirs: new Set(liveInputs.map(({ changeDir }) => changeDir)),
  };
}

function requireLiveChange(
  root: ResolvedOpenSpecRoot,
  context: ChangeLifecycleContext,
  slug: string
): ChangeSnapshotEntry {
  if (!isValidChangeSlug(slug)) {
    throw new ChangeDependencyError('invalid_change_slug', `Invalid change slug '${slug}'.`);
  }
  const changeDir = path.join(root.changesDir, slug);
  const status = context.statusesByDir.get(changeDir);
  if (!status) {
    throw new ChangeDependencyError('change_not_found', `Change '${slug}' not found.`);
  }
  if (status.kind === 'missing') {
    throw new ChangeDependencyError(
      'invalid_change_metadata',
      `Change '${slug}' is missing ${LIFECYCLE_METADATA_FILENAME}.`
    );
  }
  if (status.kind === 'invalid') {
    throw new ChangeDependencyError(
      'invalid_change_metadata',
      `Change '${slug}' has invalid ${LIFECYCLE_METADATA_FILENAME}: ${status.problems.join('; ')}`
    );
  }
  const idKey = canonicalId(status.metadata.id);
  if (context.snapshot.conflictedIds.has(idKey)) {
    throw new ChangeDependencyError(
      'conflicted_change',
      `Change '${slug}' (${status.metadata.id}) has duplicate identity conflicts.`
    );
  }
  const entry = context.snapshot.byId.get(idKey);
  if (!entry || !context.liveDirs.has(entry.changeDir)) {
    throw new ChangeDependencyError('change_not_found', `Change '${slug}' not found.`);
  }
  return entry;
}

function findDependencyCycle(
  snapshot: ChangeSnapshot,
  selfId: string,
  startDepId: string
): string[] | null {
  const startId = canonicalId(startDepId);
  const parent = new Map<string, string | null>([[startId, null]]);
  const queue: string[] = [startId];
  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i]!;
    const currentEntry = snapshot.byId.get(current);
    if (!currentEntry) continue;
    for (const rawDep of currentEntry.metadata.depends_on ?? []) {
      const nextId = canonicalId(rawDep);
      if (nextId === selfId) {
        const chain: string[] = [];
        let cursor: string | null = current;
        while (cursor !== null) {
          chain.push(cursor);
          cursor = parent.get(cursor) ?? null;
        }
        chain.reverse();
        return [selfId, ...chain, selfId];
      }
      if (nextId === current || parent.has(nextId) || !snapshot.byId.has(nextId)) {
        continue;
      }
      parent.set(nextId, current);
      queue.push(nextId);
    }
  }
  return null;
}

function resolveDependencyEntries(
  snapshot: ChangeSnapshot,
  dependsOn: readonly string[]
): ChangeDependencyEntry[] {
  return dependsOn.map((depId) => {
    const outcome = resolveDependency(snapshot, depId);
    if (outcome.kind === 'satisfied' || outcome.kind === 'blocked') {
      return {
        id: depId,
        slug: outcome.upstream.slug,
        state: outcome.upstream.state,
        status: outcome.kind,
      };
    }
    return {
      id: depId,
      slug: null,
      state: null,
      status: outcome.kind,
    };
  });
}

function resolveTargetDependency(
  snapshot: ChangeSnapshot,
  self: ChangeSnapshotEntry,
  selector: string
): ChangeSnapshotEntry {
  const bySlug = snapshot.bySlug.get(selector);
  const candidate = bySlug ?? (isUuid(selector) ? snapshot.byId.get(canonicalId(selector)) : undefined);
  if (!candidate) {
    if (isUuid(selector) && snapshot.conflictedIds.has(canonicalId(selector))) {
      throw new ChangeDependencyError(
        'conflicted_dependency',
        `Conflicted depends_on reference '${selector}' matches duplicate change identity.`
      );
    }
    throw new ChangeDependencyError(
      'dangling_dependency',
      `Dangling depends_on reference '${selector}' does not match any active, archived, or completed change.`
    );
  }
  if (canonicalId(candidate.id) === canonicalId(self.id)) {
    throw new ChangeDependencyError(
      'self_dependency',
      `Self-dependency in depends_on: '${self.slug}' (${candidate.id}) cannot depend on itself.`
    );
  }
  return candidate;
}

function validateCandidateDependencies(
  snapshot: ChangeSnapshot,
  self: ChangeSnapshotEntry,
  candidateDependsOn: readonly string[]
): void {
  const selfId = canonicalId(self.id);
  for (const depId of candidateDependsOn) {
    if (canonicalId(depId) === selfId) {
      throw new ChangeDependencyError(
        'self_dependency',
        `Self-dependency in depends_on: '${self.slug}' (${depId}) cannot depend on itself.`
      );
    }
    const outcome = resolveDependency(snapshot, depId);
    if (outcome.kind === 'dangling') {
      throw new ChangeDependencyError(
        'dangling_dependency',
        `Dangling depends_on reference '${depId}' does not match any active, archived, or completed change.`
      );
    }
    if (outcome.kind === 'conflict') {
      throw new ChangeDependencyError(
        'conflicted_dependency',
        `Conflicted depends_on reference '${depId}' matches duplicate change identity.`
      );
    }
    const cycle = findDependencyCycle(snapshot, selfId, depId);
    if (cycle) {
      const labels = cycle.map((id) => snapshot.byId.get(id)?.slug ?? id);
      throw new ChangeDependencyError(
        'cyclic_dependency',
        `Cyclic depends_on dependency: ${labels.join(' -> ')}.`
      );
    }
  }
}

async function writeDependsOn(
  changeDir: string,
  nextDependsOn: readonly string[]
): Promise<void> {
  const metaPath = path.join(changeDir, LIFECYCLE_METADATA_FILENAME);
  const originalYaml = await fs.readFile(metaPath, 'utf-8');
  const doc = yaml.parseDocument(originalYaml);
  if (nextDependsOn.length === 0) {
    doc.delete('depends_on');
  } else {
    doc.set('depends_on', [...nextDependsOn]);
  }
  await writeFileAtomically(metaPath, doc.toString(), { mode: 'preserve' });
}

function diagnosticFromError(error: unknown): StoreDiagnostic {
  if (error instanceof ChangeDependencyError) {
    return {
      severity: 'error',
      code: error.code,
      message: error.message,
      ...(error.fix ? { fix: error.fix } : {}),
    };
  }
  return {
    severity: 'error',
    code: 'change_dependency_error',
    message: error instanceof Error ? error.message : String(error),
  };
}

function emitFailure(
  slug: string,
  root: ResolvedOpenSpecRoot | null,
  options: ChangeDependencyOptions,
  error: unknown
): void {
  const diagnostic = diagnosticFromError(error);
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          change: slug,
          dependencies: [],
          status: [diagnostic],
          root: root ? toRootOutput(root) : null,
        },
        null,
        2
      )
    );
  } else {
    console.error(`Error: ${diagnostic.message}`);
    if (diagnostic.fix) console.error(`Fix: ${diagnostic.fix}`);
  }
  process.exitCode = 1;
}

function printDependencyTable(slug: string, dependencies: readonly ChangeDependencyEntry[]): void {
  console.log(`Change: ${slug}`);
  if (dependencies.length === 0) {
    console.log('Dependencies: (none)');
    return;
  }
  const labels = dependencies.map((dep) => dep.slug ?? dep.id);
  const labelWidth = Math.max('DEPENDENCY'.length, ...labels.map((label) => label.length));
  const stateWidth = Math.max('STATE'.length, ...dependencies.map((dep) => (dep.state ?? '-').length));
  console.log(`${'DEPENDENCY'.padEnd(labelWidth)}   ${'STATE'.padEnd(stateWidth)}   STATUS`);
  for (let i = 0; i < dependencies.length; i += 1) {
    const dep = dependencies[i]!;
    console.log(
      `${labels[i]!.padEnd(labelWidth)}   ${(dep.state ?? '-').padEnd(stateWidth)}   ${dep.status}`
    );
  }
}

export async function changeDependencyListCommand(
  slug: string,
  options: ChangeDependencyOptions = {}
): Promise<void> {
  let root: ResolvedOpenSpecRoot | null = null;
  try {
    root = await resolveRootForCommand(options, {
      json: options.json,
      failurePayload: { change: slug, dependencies: [], root: null },
    });
    if (!root) return;

    const context = await loadLifecycleContext(root);
    const self = requireLiveChange(root, context, slug);
    const dependencies = resolveDependencyEntries(context.snapshot, self.metadata.depends_on ?? []);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change: self.slug,
            id: self.id,
            dependencies,
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    printDependencyTable(self.slug, dependencies);
  } catch (error) {
    emitFailure(slug, root, options, error);
  }
}

export async function changeDependencyAddCommand(
  slug: string,
  deps: readonly string[],
  options: ChangeDependencyOptions = {}
): Promise<void> {
  let root: ResolvedOpenSpecRoot | null = null;
  try {
    if (deps.length === 0) {
      throw new ChangeDependencyError(
        'missing_dependency',
        'At least one dependency slug or UUID is required.'
      );
    }
    root = await resolveRootForCommand(options, {
      json: options.json,
      failurePayload: { change: slug, dependencies: [], root: null },
    });
    if (!root) return;

    const context = await loadLifecycleContext(root);
    const self = requireLiveChange(root, context, slug);
    const current = self.metadata.depends_on ?? [];
    const seen = new Set(current.map(canonicalId));
    const nextDependsOn = [...current];
    const added: string[] = [];

    for (const selector of deps) {
      const target = resolveTargetDependency(context.snapshot, self, selector);
      const targetKey = canonicalId(target.id);
      if (seen.has(targetKey)) continue;
      seen.add(targetKey);
      nextDependsOn.push(target.id);
      added.push(target.id);
    }

    validateCandidateDependencies(context.snapshot, self, nextDependsOn);
    const changed = added.length > 0;
    if (changed) {
      await writeDependsOn(self.changeDir, nextDependsOn);
    }
    const dependencies = resolveDependencyEntries(context.snapshot, nextDependsOn);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change: self.slug,
            id: self.id,
            changed,
            added,
            dependencies,
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    printDependencyTable(self.slug, dependencies);
  } catch (error) {
    emitFailure(slug, root, options, error);
  }
}

export async function changeDependencyRemoveCommand(
  slug: string,
  deps: readonly string[],
  options: ChangeDependencyOptions = {}
): Promise<void> {
  let root: ResolvedOpenSpecRoot | null = null;
  try {
    if (deps.length === 0) {
      throw new ChangeDependencyError(
        'missing_dependency',
        'At least one dependency slug or UUID is required.'
      );
    }
    root = await resolveRootForCommand(options, {
      json: options.json,
      failurePayload: { change: slug, dependencies: [], root: null },
    });
    if (!root) return;

    const context = await loadLifecycleContext(root);
    const self = requireLiveChange(root, context, slug);
    const current = self.metadata.depends_on ?? [];
    const removeKeys = new Set<string>();
    for (const selector of deps) {
      const resolved = context.snapshot.bySlug.get(selector);
      if (resolved) {
        removeKeys.add(canonicalId(resolved.id));
      } else if (isUuid(selector)) {
        removeKeys.add(canonicalId(selector));
      } else {
        throw new ChangeDependencyError(
          'dangling_dependency',
          `Unknown dependency '${selector}': does not match any active, archived, or completed change.`
        );
      }
    }

    const nextDependsOn: string[] = [];
    const removed: string[] = [];
    for (const existing of current) {
      if (removeKeys.has(canonicalId(existing))) {
        removed.push(existing);
      } else {
        nextDependsOn.push(existing);
      }
    }

    const changed = removed.length > 0;
    if (changed) {
      await writeDependsOn(self.changeDir, nextDependsOn);
    }
    const dependencies = resolveDependencyEntries(context.snapshot, nextDependsOn);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change: self.slug,
            id: self.id,
            changed,
            removed,
            dependencies,
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    printDependencyTable(self.slug, dependencies);
  } catch (error) {
    emitFailure(slug, root, options, error);
  }
}

export async function changeDependencySetCommand(
  slug: string,
  deps: readonly string[],
  options: ChangeDependencySetOptions = {}
): Promise<void> {
  let root: ResolvedOpenSpecRoot | null = null;
  try {
    const clear = options.clear === true;
    if (clear && deps.length > 0) {
      throw new ChangeDependencyError(
        'conflicting_options',
        'Cannot combine --clear with dependency arguments.'
      );
    }
    if (!clear && deps.length === 0) {
      throw new ChangeDependencyError(
        'missing_dependency',
        'Provide at least one dependency slug or UUID, or pass --clear.'
      );
    }
    root = await resolveRootForCommand(options, {
      json: options.json,
      failurePayload: { change: slug, dependencies: [], root: null },
    });
    if (!root) return;

    const context = await loadLifecycleContext(root);
    const self = requireLiveChange(root, context, slug);
    const current = self.metadata.depends_on ?? [];
    const seen = new Set<string>();
    const nextDependsOn: string[] = [];

    if (!clear) {
      for (const selector of deps) {
        const target = resolveTargetDependency(context.snapshot, self, selector);
        const targetKey = canonicalId(target.id);
        if (seen.has(targetKey)) continue;
        seen.add(targetKey);
        nextDependsOn.push(target.id);
      }
      validateCandidateDependencies(context.snapshot, self, nextDependsOn);
    }

    const changed =
      current.length !== nextDependsOn.length ||
      current.some((id, index) => canonicalId(id) !== canonicalId(nextDependsOn[index]!));
    if (changed) {
      await writeDependsOn(self.changeDir, nextDependsOn);
    }
    const dependencies = resolveDependencyEntries(context.snapshot, nextDependsOn);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            change: self.slug,
            id: self.id,
            changed,
            dependencies,
            root: toRootOutput(root),
          },
          null,
          2
        )
      );
      return;
    }
    printDependencyTable(self.slug, dependencies);
  } catch (error) {
    emitFailure(slug, root, options, error);
  }
}
