import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, type Dirent } from 'fs';
import path from 'path';

import {
  checkCrossMachineCalls,
  checkStateMachineModel,
  extractCrossMachineCalls,
  isValidFsmSlug,
  resolveFsmPath,
  parseStateMachineModel,
  rewriteFsmRefInContent,
  type FsmLifecycle,
  type FsmRefBinding,
  type ParsedStateMachineModel,
  type StateMachineNode,
  type StateMachineTransition,
} from '../core/model/index.js';
import { getGlobalDataDir } from '../core/global-config.js';
import {
  resolveRootForCommand,
  withStoreFlag,
  type ResolvedOpenSpecRoot,
} from '../core/root-selection.js';
import { validateChangeName } from '../utils/change-utils.js';
import { FileSystemUtils } from '../utils/file-system.js';
import type { StoreDiagnostic } from '../core/store/errors.js';

export interface FsmReference {
  source: 'global' | 'change';
  change?: string;
  path: string;
  line: number;
  content: string;
}

export class FsmCommandError extends Error {
  readonly diagnostic: StoreDiagnostic;
  readonly references?: FsmReference[];

  constructor(
    message: string,
    code: string,
    options: { fix?: string; references?: FsmReference[] } = {}
  ) {
    super(message);
    this.name = 'FsmCommandError';
    this.diagnostic = {
      severity: 'error',
      code,
      message,
      ...(options.fix !== undefined ? { fix: options.fix } : {}),
    };
    if (options.references !== undefined) {
      this.references = options.references;
    }
  }
}

export interface FsmCreateOptions {
  change: string;
  lifecycle: string;
  body?: string;
  json?: boolean;
  store?: string;
}

export interface FsmEditOptions {
  change: string;
  body: string;
  force?: boolean;
  json?: boolean;
  store?: string;
}

export interface FsmRemoveOptions {
  change: string;
  force?: boolean;
  json?: boolean;
  store?: string;
}

export interface FsmRenameOptions {
  change: string;
  json?: boolean;
  store?: string;
}

export interface FsmListOptions {
  change?: string;
  json?: boolean;
  store?: string;
}

export interface FsmListItem {
  slug: string;
  lifecycle: FsmLifecycle;
  path: string;
}

export interface FsmShowOptions extends FsmListOptions {
  state?: string;
  event?: string;
}

export interface FsmShowState {
  id: string;
  label: string;
  description?: string;
  parentId?: string;
  isComposite?: boolean;
  line: number;
}

export interface FsmShowTransition {
  from: string;
  to: string;
  event?: string;
  guard?: string;
  effect?: string;
  note?: string;
  rawLabel?: string;
  line: number;
}

export interface FsmShowOutput {
  slug: string;
  path: string;
  mode: 'full' | 'delta';
  lifecycle: FsmLifecycle;
  direction?: string;
  filters?: {
    state?: string;
    event?: string;
  };
  stateCount: number;
  transitionCount: number;
  states: FsmShowState[];
  transitions?: FsmShowTransition[];
}

function toShowState(state: StateMachineNode): FsmShowState {
  return {
    id: state.id,
    label: state.label,
    ...(state.description !== undefined ? { description: state.description } : {}),
    ...(state.parentId !== undefined ? { parentId: state.parentId } : {}),
    ...(state.isComposite ? { isComposite: true } : {}),
    line: state.line,
  };
}

function toShowTransition(transition: StateMachineTransition): FsmShowTransition {
  return {
    from: transition.from,
    to: transition.to,
    ...(transition.event !== undefined ? { event: transition.event } : {}),
    ...(transition.guard !== undefined ? { guard: transition.guard } : {}),
    ...(transition.effect !== undefined ? { effect: transition.effect } : {}),
    ...(transition.note !== undefined ? { note: transition.note } : {}),
    ...(transition.rawLabel !== undefined ? { rawLabel: transition.rawLabel } : {}),
    line: transition.line,
  };
}

function formatTransitionLabel(transition: FsmShowTransition): string {
  const head = [
    transition.event,
    transition.guard !== undefined ? `[${transition.guard}]` : undefined,
  ]
    .filter(Boolean)
    .join(' ');
  const effect = transition.effect !== undefined ? `/ ${transition.effect}` : '';
  const body = [head, effect].filter(Boolean).join(' ');
  const note = transition.note !== undefined ? `# ${transition.note}` : '';
  return [body, note].filter(Boolean).join(' ');
}

function normalizeFilterOption(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${flag} must not be empty.`);
  }
  return trimmed;
}

async function resolveFsmDirectory(root: ResolvedOpenSpecRoot, change?: string): Promise<string> {
  if (change === undefined) return path.join(path.dirname(root.specsDir), 'fsms');
  const validation = validateChangeName(change);
  if (!validation.valid || change === 'archive') {
    throw new Error(validation.error ?? `Invalid change '${change}'`);
  }
  const changeDir = path.join(root.changesDir, change);
  FileSystemUtils.assertPathWithin(root.changesDir, changeDir);
  try {
    if (!(await fs.stat(changeDir)).isDirectory()) throw new Error(`Invalid change '${change}'`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Change '${change}' not found`);
    }
    throw error;
  }
  return FileSystemUtils.resolveProjectArtifactPath(changeDir, 'fsms');
}

export async function fsmListCommand(options: FsmListOptions = {}): Promise<void> {
  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
      failurePayload: { fsms: [], root: null },
    }
  );
  if (!root) {
    return;
  }

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
  const items: FsmListItem[] = [];
  const invalidItems: string[] = [];

  let entries: Dirent[];
  try {
    entries = await fs.readdir(fsmsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
    entries = [];
  }

  for (const entry of entries) {
    if (!entry.name.toLowerCase().endsWith('.mmd')) {
      continue;
    }
    const fullPath = path.join(fsmsDir, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        if (!(await fs.stat(fullPath)).isFile()) {
          continue;
        }
        FileSystemUtils.assertPathWithin(fsmsDir, fullPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        throw error;
      }
    } else if (!entry.isFile()) {
      continue;
    }

    const content = await fs.readFile(fullPath, 'utf-8');
    const parsed = parseStateMachineModel(content, { filePath: fullPath });
    const errors = parsed.issues.filter((issue) => issue.level === 'ERROR');
    if (errors.length > 0) {
      const relativePath = FileSystemUtils.toPosixPath(path.relative(planningRoot, fullPath));
      invalidItems.push(
        ...errors.map((issue) => `${relativePath}:${issue.line ?? '?'}: ${issue.message}`)
      );
      continue;
    }

    items.push({
      slug: parsed.model.metadata.slug,
      lifecycle: parsed.model.metadata.lifecycle,
      path: FileSystemUtils.toPosixPath(path.relative(planningRoot, fullPath)),
    });
  }

  if (invalidItems.length > 0) {
    throw new Error(`Invalid FSM files:\n  - ${invalidItems.join('\n  - ')}`);
  }

  items.sort((a, b) => a.slug.localeCompare(b.slug));

  if (options.json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }

  if (items.length === 0) {
    console.log('No FSMs found');
    return;
  }

  for (const item of items) {
    console.log(`${item.slug}: ${item.path} (${item.lifecycle})`);
  }
}

export async function fsmShowCommand(name: string, options: FsmShowOptions = {}): Promise<void> {
  const stateFilter = normalizeFilterOption(options.state, '--state');
  const eventFilter = normalizeFilterOption(options.event, '--event');

  const root = await resolveRootForCommand(
    { store: options.store },
    {
      json: options.json,
    }
  );
  if (!root) {
    return;
  }

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
  const fsmPath = resolveFsmPath(fsmsDir, name);
  const relativePath = FileSystemUtils.toPosixPath(path.relative(planningRoot, fsmPath));

  let content: string;
  try {
    content = await fs.readFile(fsmPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`FSM '${name}' not found at ${relativePath}`);
    }
    throw error;
  }

  const validation = checkStateMachineModel(content, { filePath: fsmPath });
  const errors = validation.issues.filter((issue) => issue.level === 'ERROR');
  if (errors.length > 0) {
    const details = errors.map((issue) => `line ${issue.line ?? '?'}: ${issue.message}`).join('; ');
    throw new Error(`Failed to validate FSM '${name}' at ${relativePath}: ${details}`);
  }
  const parsed = { model: validation.model };

  const stateIds = new Set(parsed.model.states.map((state) => state.id));
  const eventNames = new Set(
    parsed.model.transitions
      .map((transition) => transition.event)
      .filter((event): event is string => event !== undefined)
  );
  if (stateFilter !== undefined && !stateIds.has(stateFilter)) {
    const availableStates = stateIds.size > 0 ? [...stateIds].join(', ') : '(none)';
    throw new Error(`Unknown state '${stateFilter}'. Available states: ${availableStates}`);
  }
  if (eventFilter !== undefined && !eventNames.has(eventFilter)) {
    const availableEvents = eventNames.size > 0 ? [...eventNames].join(', ') : '(none)';
    throw new Error(`Unknown event '${eventFilter}'. Available events: ${availableEvents}`);
  }

  const filtersActive = Boolean(stateFilter || eventFilter);
  const filteredTransitions = parsed.model.transitions.filter((transition) => {
    if (stateFilter && transition.from !== stateFilter && transition.to !== stateFilter) {
      return false;
    }
    if (eventFilter && transition.event !== eventFilter) {
      return false;
    }
    return true;
  });

  const filteredStates = !filtersActive
    ? parsed.model.states
    : eventFilter
      ? parsed.model.states.filter((state) =>
          filteredTransitions.some(
            (transition) => transition.from === state.id || transition.to === state.id
          )
        )
      : parsed.model.states.filter((state) => state.id === stateFilter);

  const includeTransitions = filtersActive;
  const output: FsmShowOutput = {
    slug: parsed.model.metadata.slug,
    path: relativePath,
    mode: parsed.model.metadata.mode,
    lifecycle: parsed.model.metadata.lifecycle,
    ...(parsed.model.direction !== undefined ? { direction: parsed.model.direction } : {}),
    ...(filtersActive
      ? {
          filters: {
            ...(stateFilter ? { state: stateFilter } : {}),
            ...(eventFilter ? { event: eventFilter } : {}),
          },
        }
      : {}),
    stateCount: filteredStates.length,
    transitionCount: filteredTransitions.length,
    states: filteredStates.map(toShowState),
    ...(includeTransitions
      ? { transitions: filteredTransitions.map(toShowTransition) }
      : {}),
  };

  if (options.json) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  console.log(`FSM: ${output.slug} (${output.path}, ${output.lifecycle})`);
  if (output.direction) {
    console.log(`Direction: ${output.direction}`);
  }
  if (output.filters) {
    const filterParts = [
      output.filters.state ? `state=${output.filters.state}` : undefined,
      output.filters.event ? `event=${output.filters.event}` : undefined,
    ].filter(Boolean);
    console.log(`Filters: ${filterParts.join(', ')}`);
  }

  console.log(`States (${output.stateCount}):`);
  if (output.states.length === 0) {
    console.log('  (none)');
  } else {
    for (const state of output.states) {
      const labelSuffix = state.label !== state.id ? `: ${state.label}` : '';
      console.log(`  ${state.id}${labelSuffix}`);
    }
  }

  if (!includeTransitions) {
    console.log(`Transitions: ${output.transitionCount}`);
    return;
  }

  console.log(`Transitions (${output.transitionCount}):`);
  if (!output.transitions || output.transitions.length === 0) {
    console.log('  (none)');
  } else {
    for (const transition of output.transitions) {
      const label = formatTransitionLabel(transition);
      console.log(`  ${transition.from} --> ${transition.to}${label ? ` : ${label}` : ''}`);
    }
  }
}

function assertValidFsmSlug(slug: string): void {
  if (!isValidFsmSlug(slug) || slug === 'model') {
    throw new FsmCommandError(
      `Invalid FSM slug '${slug}'. Use lowercase kebab-case without path separators or reserved name 'model'.`,
      'invalid_fsm_slug'
    );
  }
}

function assertValidLifecycle(value: string): FsmLifecycle {
  if (value !== 'terminating' && value !== 'persistent') {
    throw new FsmCommandError(
      `Invalid --lifecycle '${value}': expected 'terminating' or 'persistent'.`,
      'invalid_fsm_lifecycle'
    );
  }
  return value;
}

function defaultFsmBody(lifecycle: FsmLifecycle): string {
  if (lifecycle === 'terminating') {
    return [
      'stateDiagram-v2',
      '    state "Idle" as Idle',
      '    state "Done" as Done',
      '    [*] --> Idle : start',
      '    Idle --> Done : finish',
      '    Done --> [*] : close',
    ].join('\n');
  }
  return [
    'stateDiagram-v2',
    '    state "Idle" as Idle',
    '    state "Running" as Running',
    '    [*] --> Idle : start',
    '    Idle --> Running : run',
    '    Running --> Idle : reset',
  ].join('\n');
}

function normalizeBodyInput(rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) {
    throw new FsmCommandError('FSM --body must not be empty.', 'invalid_fsm_body');
  }
  if (/^%%\s*(?:tspec-fsm|id|ref)\s*:/im.test(trimmed)) {
    throw new FsmCommandError(
      'FSM --body must not include tool-maintained "%% tspec-fsm:", "%% id:", or "%% ref:" headers.',
      'invalid_fsm_body'
    );
  }
  return trimmed;
}

function buildManagedFsmContent(
  headerLine: string,
  body: string,
  id?: string,
  refs: readonly { slug: string; id: string }[] = []
): string {
  const lines = [headerLine];
  if (id !== undefined) lines.push(`%% id: ${id}`);
  const sortedRefs = [...refs].sort((a, b) => a.slug.localeCompare(b.slug));
  for (const ref of sortedRefs) lines.push(`%% ref: ${ref.slug}=${ref.id}`);
  lines.push(body);
  return `${lines.join('\n')}\n`;
}

async function loadPublishedGlobalModels(planningRoot: string): Promise<ParsedStateMachineModel[]> {
  const fsmsDir = path.join(planningRoot, 'fsms');
  let entries: Dirent[];
  try {
    entries = await fs.readdir(fsmsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const models: ParsedStateMachineModel[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.mmd')) continue;
    const fullPath = path.join(fsmsDir, entry.name);
    const content = await fs.readFile(fullPath, 'utf-8');
    const parsed = parseStateMachineModel(content, { filePath: fullPath });
    if (parsed.model.metadata.slug) models.push(parsed.model);
  }
  return models;
}

async function resolveManagedRefsForCalls(
  planningRoot: string,
  slug: string,
  relativePath: string,
  model: ParsedStateMachineModel,
  existingRefs: readonly FsmRefBinding[] = []
): Promise<Array<{ slug: string; id: string }>> {
  const calls = extractCrossMachineCalls(model);
  if (calls.length === 0) return [];

  const globalModels = await loadPublishedGlobalModels(planningRoot);
  const peerModels = globalModels.filter((candidate) => candidate.metadata.slug !== slug);
  // Strip existing refs during lookup so newly added valid global calls are resolved cleanly.
  const probeModel: ParsedStateMachineModel = {
    ...model,
    metadata: { ...model.metadata, refs: undefined },
  };
  const crossIssues = checkCrossMachineCalls([probeModel, ...peerModels]).filter(
    (issue) => issue.path === model.filePath
  );
  if (crossIssues.length > 0) {
    const details = crossIssues.map((issue) => `line ${issue.line ?? '?'}: ${issue.message}`).join('; ');
    throw new FsmCommandError(
      `Invalid cross-machine call in FSM '${slug}' at ${relativePath}: ${details}`,
      'invalid_fsm_cross_call'
    );
  }

  const globalBySlug = new Map(peerModels.map((candidate) => [candidate.metadata.slug, candidate]));
  const existingBySlug = new Map(existingRefs.map((ref) => [ref.slug, ref.id]));
  const referencedSlugs = new Set(calls.map((call) => call.targetSlug));
  const resolved: Array<{ slug: string; id: string }> = [];
  for (const targetSlug of [...referencedSlugs].sort((a, b) => a.localeCompare(b))) {
    const targetId = globalBySlug.get(targetSlug)?.metadata.id ?? existingBySlug.get(targetSlug);
    if (targetId !== undefined) {
      resolved.push({ slug: targetSlug, id: targetId });
    }
  }
  return resolved;
}

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tempPath, content, 'utf-8');
    await fs.rename(tempPath, targetPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function validateCheckedFsmContent(slug: string, content: string, filePath: string, relativePath: string) {
  const validation = checkStateMachineModel(content, { filePath });
  const errors = validation.issues.filter((issue) => issue.level === 'ERROR');
  if (errors.length > 0) {
    const details = errors.map((issue) => `line ${issue.line ?? '?'}: ${issue.message}`).join('; ');
    throw new FsmCommandError(
      `Invalid FSM '${slug}' at ${relativePath}: ${details}`,
      'invalid_fsm_model'
    );
  }
  return validation.model;
}

async function scanFsmReferences(
  root: ResolvedOpenSpecRoot,
  excludeChange: string,
  targetSlug: string,
  removedEvents?: ReadonlySet<string>
): Promise<FsmReference[]> {
  const planningRoot = path.dirname(root.specsDir);
  const references: FsmReference[] = [];
  const patterns: RegExp[] =
    removedEvents && removedEvents.size > 0
      ? [...removedEvents].map(
          (event) => new RegExp(`\\b${targetSlug}\\.${event.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
        )
      : [
          new RegExp(`^%%\\s*tspec-fsm\\s*:.*\\bslug=${targetSlug}\\b`),
          new RegExp(`\\b${targetSlug}\\.[A-Za-z_][A-Za-z0-9_]*\\b`),
        ];

  const scanDir = async (
    dir: string,
    baseRoot: string,
    source: 'global' | 'change',
    changeName?: string
  ): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.mmd')) continue;
      const fullPath = path.join(dir, entry.name);
      const raw = await fs.readFile(fullPath, 'utf-8');
      const rel = FileSystemUtils.toPosixPath(path.relative(baseRoot, fullPath));
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (patterns.some((pattern) => pattern.test(line))) {
          references.push({
            source,
            ...(changeName !== undefined ? { change: changeName } : {}),
            path: rel,
            line: i + 1,
            content: line.trim(),
          });
        }
      }
    }
  };

  await scanDir(path.join(planningRoot, 'fsms'), planningRoot, 'global');

  let changeEntries: Dirent[];
  try {
    changeEntries = await fs.readdir(root.changesDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return references;
    throw error;
  }
  for (const entry of changeEntries) {
    if (!entry.isDirectory() || entry.name === 'archive' || entry.name === excludeChange) continue;
    const changeDir = path.join(root.changesDir, entry.name);
    await scanDir(path.join(changeDir, 'fsms'), changeDir, 'change', entry.name);
  }
  return references;
}

function formatReferencesSummary(references: readonly FsmReference[]): string {
  return references
    .map((ref) => {
      const origin = ref.source === 'global' ? 'global' : `change:${ref.change}`;
      return `[${origin}] ${ref.path}:${ref.line}: ${ref.content}`;
    })
    .join('; ');
}

interface PendingFsmConfirmation {
  change: string;
  operation: 'remove' | 'edit';
  slug: string;
  removedStates: string[];
  removedEvents: string[];
  sourceSha256: string;
  referencesSha256: string;
}

function sha256Text(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function confirmationLedgerPath(planningRoot: string): string {
  const key = sha256Text(path.resolve(planningRoot));
  return path.join(getGlobalDataDir(), 'fsm-confirmations', `${key}.json`);
}

async function readConfirmationLedger(
  planningRoot: string
): Promise<Record<string, PendingFsmConfirmation>> {
  const filePath = confirmationLedgerPath(planningRoot);
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf-8')) as Record<string, PendingFsmConfirmation>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

async function writeConfirmationLedger(
  planningRoot: string,
  ledger: Record<string, PendingFsmConfirmation>
): Promise<void> {
  await writeFileAtomic(confirmationLedgerPath(planningRoot), `${JSON.stringify(ledger, null, 2)}\n`);
}

async function requireImpactConfirmation(input: {
  planningRoot: string;
  change: string;
  operation: 'remove' | 'edit';
  slug: string;
  removedStates: string[];
  removedEvents: string[];
  sourceContent: string;
  references: FsmReference[];
  force: boolean;
}): Promise<void> {
  const sortedRefs = [...input.references].sort((a, b) =>
    JSON.stringify([a.source, a.change ?? '', a.path, a.line, a.content]).localeCompare(
      JSON.stringify([b.source, b.change ?? '', b.path, b.line, b.content])
    )
  );
  const snapshot: PendingFsmConfirmation = {
    change: input.change,
    operation: input.operation,
    slug: input.slug,
    removedStates: input.removedStates,
    removedEvents: input.removedEvents,
    sourceSha256: sha256Text(input.sourceContent),
    referencesSha256: sha256Text(JSON.stringify(sortedRefs)),
  };
  const ledgerKey = `${input.change}:${input.operation}:${input.slug}`;
  const ledger = await readConfirmationLedger(input.planningRoot);
  const previous = ledger[ledgerKey];
  const matchesPrevious =
    previous !== undefined &&
    previous.sourceSha256 === snapshot.sourceSha256 &&
    previous.referencesSha256 === snapshot.referencesSha256 &&
    JSON.stringify(previous.removedStates) === JSON.stringify(snapshot.removedStates) &&
    JSON.stringify(previous.removedEvents) === JSON.stringify(snapshot.removedEvents);

  if (matchesPrevious && input.force) {
    delete ledger[ledgerKey];
    await writeConfirmationLedger(input.planningRoot, ledger);
    return;
  }

  ledger[ledgerKey] = snapshot;
  await writeConfirmationLedger(input.planningRoot, ledger);

  const code = sortedRefs.length > 0 ? 'fsm_references_exist' : 'fsm_confirmation_required';
  const targetDetail =
    input.operation === 'remove'
      ? `Removing FSM '${input.slug}'`
      : `Edit removes${input.removedStates.length > 0 ? ` state(s) [${input.removedStates.join(', ')}]` : ''}${input.removedStates.length > 0 && input.removedEvents.length > 0 ? ' and' : ''}${input.removedEvents.length > 0 ? ` event(s) [${input.removedEvents.join(', ')}]` : ''} from '${input.slug}'`;
  const impactDetail =
    sortedRefs.length > 0
      ? `referenced by ${sortedRefs.length} location(s): ${formatReferencesSummary(sortedRefs)}.`
      : 'affects 0 visible external references; explicit confirmation is still required on the first attempt.';
  throw new FsmCommandError(
    `${targetDetail} ${impactDetail}`,
    code,
    {
      fix: `Re-run with --force to confirm this exact deletion in change '${input.change}'.`,
      references: sortedRefs,
    }
  );
}

export async function fsmCreateCommand(slug: string, options: FsmCreateOptions): Promise<void> {
  assertValidFsmSlug(slug);
  const lifecycle = assertValidLifecycle(options.lifecycle);
  const body = options.body !== undefined ? normalizeBodyInput(options.body) : defaultFsmBody(lifecycle);
  const root = await resolveRootForCommand(
    { store: options.store },
    { json: options.json }
  );
  if (!root) return;

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
  const targetPath = resolveFsmPath(fsmsDir, slug);
  const relativePath = FileSystemUtils.toPosixPath(path.relative(planningRoot, targetPath));

  try {
    await fs.access(targetPath);
    throw new FsmCommandError(
      `FSM '${slug}' already exists at ${relativePath}. Use 'tspec fsm edit ${slug} --change ${options.change} --body <mermaid>' to update it.`,
      'fsm_exists'
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const headerLine = `%% tspec-fsm: mode=full slug=${slug} lifecycle=${lifecycle}`;
  const id = randomUUID();
  const initialContent = buildManagedFsmContent(headerLine, body, id);
  const initialModel = validateCheckedFsmContent(slug, initialContent, targetPath, relativePath);
  const refs = await resolveManagedRefsForCalls(planningRoot, slug, relativePath, initialModel);
  const content = buildManagedFsmContent(headerLine, body, id, refs);
  const model = validateCheckedFsmContent(slug, content, targetPath, relativePath);
  await writeFileAtomic(targetPath, content);

  const next = withStoreFlag(root, 'tspec instruction fsm --content');
  const payload = {
    slug: model.metadata.slug,
    id,
    change: options.change,
    path: relativePath,
    mode: model.metadata.mode,
    lifecycle: model.metadata.lifecycle,
    stateCount: model.states.length,
    transitionCount: model.transitions.length,
    ...(refs.length > 0 ? { refs } : {}),
    published: false,
    next,
  };
  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`Created FSM '${payload.slug}' at ${payload.path} (${payload.lifecycle}, change-local; not yet published).`);
  console.log(`Next: ${payload.next}`);
}

export async function fsmEditCommand(slug: string, options: FsmEditOptions): Promise<void> {
  assertValidFsmSlug(slug);
  const body = normalizeBodyInput(options.body);
  const root = await resolveRootForCommand(
    { store: options.store },
    { json: options.json }
  );
  if (!root) return;

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
  const targetPath = resolveFsmPath(fsmsDir, slug);
  const relativePath = FileSystemUtils.toPosixPath(path.relative(planningRoot, targetPath));

  let existingContent: string;
  try {
    existingContent = await fs.readFile(targetPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new FsmCommandError(`FSM '${slug}' not found at ${relativePath}.`, 'fsm_not_found');
    }
    throw error;
  }

  const existingModel = validateCheckedFsmContent(slug, existingContent, targetPath, relativePath);
  const headerLine = existingContent.split(/\r?\n/, 1)[0]!;
  const preservedId = existingModel.metadata.id;
  const probeContent = buildManagedFsmContent(headerLine, body, preservedId);
  const probeModel = validateCheckedFsmContent(slug, probeContent, targetPath, relativePath);
  const nextRefs = await resolveManagedRefsForCalls(
    planningRoot,
    slug,
    relativePath,
    probeModel,
    existingModel.metadata.refs ?? []
  );
  const nextContent = buildManagedFsmContent(headerLine, body, preservedId, nextRefs);
  const nextModel = validateCheckedFsmContent(slug, nextContent, targetPath, relativePath);

  const oldStates = new Set(existingModel.states.map((state) => state.id));
  const newStates = new Set(nextModel.states.map((state) => state.id));
  const removedStates = [...oldStates].filter((id) => !newStates.has(id)).sort();
  const oldEvents = new Set(
    existingModel.transitions
      .map((transition) => transition.event)
      .filter((event): event is string => event !== undefined)
  );
  const newEvents = new Set(
    nextModel.transitions
      .map((transition) => transition.event)
      .filter((event): event is string => event !== undefined)
  );
  const removedEvents = [...oldEvents].filter((event) => !newEvents.has(event)).sort();
  const references =
    removedEvents.length > 0 || removedStates.length > 0
      ? await scanFsmReferences(
          root,
          options.change,
          slug,
          removedStates.length > 0 ? undefined : new Set(removedEvents)
        )
      : [];

  if (removedEvents.length > 0 || removedStates.length > 0) {
    await requireImpactConfirmation({
      planningRoot,
      change: options.change,
      operation: 'edit',
      slug,
      removedStates,
      removedEvents,
      sourceContent: existingContent,
      references,
      force: options.force === true,
    });
  }

  await writeFileAtomic(targetPath, nextContent);

  const payload = {
    slug: nextModel.metadata.slug,
    ...(preservedId !== undefined ? { id: preservedId } : {}),
    change: options.change,
    path: relativePath,
    mode: nextModel.metadata.mode,
    lifecycle: nextModel.metadata.lifecycle,
    stateCount: nextModel.states.length,
    transitionCount: nextModel.transitions.length,
    ...(removedStates.length > 0 ? { removedStates } : {}),
    removedEvents,
    refs: nextRefs,
    references,
    published: false,
  };
  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`Updated FSM '${payload.slug}' at ${payload.path} (${payload.stateCount} states, ${payload.transitionCount} transitions; change-local).`);
}

export async function fsmRemoveCommand(slug: string, options: FsmRemoveOptions): Promise<void> {
  assertValidFsmSlug(slug);
  const root = await resolveRootForCommand(
    { store: options.store },
    { json: options.json }
  );
  if (!root) return;

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
  const targetPath = resolveFsmPath(fsmsDir, slug);
  const relativePath = FileSystemUtils.toPosixPath(path.relative(planningRoot, targetPath));

  try {
    await fs.access(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new FsmCommandError(`FSM '${slug}' not found at ${relativePath}.`, 'fsm_not_found');
    }
    throw error;
  }

  const references = await scanFsmReferences(root, options.change, slug);
  await requireImpactConfirmation({
    planningRoot,
    change: options.change,
    operation: 'remove',
    slug,
    removedStates: [],
    removedEvents: [],
    sourceContent: await fs.readFile(targetPath, 'utf-8'),
    references,
    force: options.force === true,
  });

  await fs.rm(targetPath);

  const payload = {
    slug,
    change: options.change,
    path: relativePath,
    removed: true,
    references,
    published: false,
  };
  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`Removed FSM '${slug}' from ${relativePath} (recorded in change '${options.change}' only; callers and global baseline were not modified).`);
}

export async function fsmRenameCommand(
  oldSlug: string,
  newSlug: string,
  options: FsmRenameOptions
): Promise<void> {
  assertValidFsmSlug(oldSlug);
  assertValidFsmSlug(newSlug);
  if (oldSlug === newSlug) {
    throw new FsmCommandError(
      `Cannot rename FSM '${oldSlug}' to the same slug.`,
      'invalid_fsm_slug'
    );
  }
  const root = await resolveRootForCommand(
    { store: options.store },
    { json: options.json }
  );
  if (!root) return;

  const planningRoot = path.dirname(root.specsDir);
  const fsmsDir = await resolveFsmDirectory(root, options.change);
  const oldPath = resolveFsmPath(fsmsDir, oldSlug);
  const newPath = resolveFsmPath(fsmsDir, newSlug);
  const oldRelative = FileSystemUtils.toPosixPath(path.relative(planningRoot, oldPath));
  const newRelative = FileSystemUtils.toPosixPath(path.relative(planningRoot, newPath));

  let existingContent: string;
  try {
    existingContent = await fs.readFile(oldPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new FsmCommandError(`FSM '${oldSlug}' not found at ${oldRelative}.`, 'fsm_not_found');
    }
    throw error;
  }

  try {
    await fs.access(newPath);
    throw new FsmCommandError(`FSM '${newSlug}' already exists at ${newRelative}.`, 'fsm_exists');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const lines = existingContent.split(/\r?\n/);
  const updatedHeader = lines[0]!.replace(new RegExp(`\\bslug=${oldSlug}\\b`), `slug=${newSlug}`);
  const nextContent = [updatedHeader, ...lines.slice(1)].join('\n');
  const nextModel = validateCheckedFsmContent(newSlug, nextContent, newPath, newRelative);
  const machineId = nextModel.metadata.id;

  const globalTargetPath = resolveFsmPath(path.join(planningRoot, 'fsms'), newSlug);
  try {
    const globalTargetContent = await fs.readFile(globalTargetPath, 'utf-8');
    const globalTargetModel = parseStateMachineModel(globalTargetContent, { filePath: globalTargetPath }).model;
    if (machineId !== undefined && globalTargetModel.metadata.id !== undefined && globalTargetModel.metadata.id !== machineId) {
      throw new FsmCommandError(
        `Cannot rename '${oldSlug}' (${machineId}) to '${newSlug}': global baseline '${newSlug}' already belongs to UUID '${globalTargetModel.metadata.id}'.`,
        'fsm_identity_conflict'
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  await writeFileAtomic(newPath, nextContent);
  await fs.rm(oldPath);

  const updatedLocalCallers: string[] = [];
  if (machineId !== undefined) {
    for (const entry of await fs.readdir(fsmsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.mmd') || entry.name === `${newSlug}.mmd`) continue;
      const callerPath = path.join(fsmsDir, entry.name);
      const callerRaw = await fs.readFile(callerPath, 'utf-8');
      const rewritten = rewriteFsmRefInContent(callerRaw, oldSlug, newSlug, machineId);
      if (rewritten.changed) {
        const callerSlug = path.basename(entry.name, '.mmd');
        const callerRel = FileSystemUtils.toPosixPath(path.relative(planningRoot, callerPath));
        validateCheckedFsmContent(callerSlug, rewritten.content, callerPath, callerRel);
        await writeFileAtomic(callerPath, rewritten.content);
        updatedLocalCallers.push(callerRel);
      }
    }
  }

  const references = await scanFsmReferences(root, options.change, oldSlug);
  const payload = {
    oldSlug,
    newSlug,
    ...(machineId !== undefined ? { id: machineId } : {}),
    change: options.change,
    oldPath: oldRelative,
    path: newRelative,
    mode: nextModel.metadata.mode,
    lifecycle: nextModel.metadata.lifecycle,
    updatedLocalCallers,
    references,
    published: false,
  };
  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  console.log(`Renamed FSM '${oldSlug}' to '${newSlug}' in change '${options.change}' only (not yet published).`);
  if (references.length > 0) {
    console.log(`Unmodified references (${references.length}): ${formatReferencesSummary(references)}`);
  }
}
