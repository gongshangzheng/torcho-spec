import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  validateChangePlanMode,
  type ChangePlanMode,
  type ChangePlanModeInput,
} from './change-workflow.js';
import type {
  ResearchOrgDocument,
  ResearchRecord,
} from './org-entity-model.js';
import {
  buildMergedResearchView,
  parseReasoningDocument,
  parseReasoningEventsDocument,
  validateReasoningGraph,
  type ReasoningEvent,
  type ReasoningGraphResult,
} from './reasoning-records.js';

const RESEARCH_ARCHIVE_CHECKS = [
  'plan_mode',
  'graph',
  'research_closure',
  'spec_closure',
  'baseline',
] as const;

export type ResearchArchiveCheck = (typeof RESEARCH_ARCHIVE_CHECKS)[number];

export type ResearchArchiveBaselineCategory = 'domain' | 'reasoning' | 'spec' | 'fsm';

export interface ResearchArchiveBaselineFile {
  readonly category: ResearchArchiveBaselineCategory;
  readonly path: string;
  readonly content: string;
}

export interface ResearchArchiveBaseline {
  readonly root: string;
  readonly files: readonly ResearchArchiveBaselineFile[];
}

export interface ResearchArchiveBaselineDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly modified: readonly string[];
}

export interface ResearchSpecClosureInput {
  readonly missing: readonly string[];
}

export interface ResearchArchiveReadinessInput {
  readonly plan_mode: ChangePlanModeInput;
  readonly documents: readonly ResearchOrgDocument[];
  readonly events?: readonly ReasoningEvent[];
  readonly publication_roots: readonly string[];
  readonly spec_closure?: ResearchSpecClosureInput;
  readonly baseline: ResearchArchiveBaseline;
  readonly expected_baseline_hash: string;
}

export type ResearchArchiveDiagnosticCode =
  | 'research_archive_plan_mode_invalid'
  | 'research_archive_graph_invalid'
  | 'research_archive_closure_open'
  | 'research_archive_negative_invalid'
  | 'research_archive_spec_closure_open'
  | 'research_archive_baseline_invalid'
  | 'research_archive_baseline_changed';

export interface ResearchArchiveDiagnostic {
  readonly code: ResearchArchiveDiagnosticCode;
  readonly entity_uuid?: string;
  readonly missing?: string;
  readonly next: string;
}

export interface ResearchArchiveReadinessResult {
  readonly valid: boolean;
  readonly mode?: ChangePlanMode;
  readonly research_applicable: boolean;
  readonly publication_permitted: boolean;
  readonly baseline_hash: string;
  readonly closure_roots: readonly string[];
  readonly closure_entities: readonly string[];
  readonly passed_checks: readonly ResearchArchiveCheck[];
  readonly diagnostics: readonly ResearchArchiveDiagnostic[];
}

export interface ChangeResearchArchiveInput {
  readonly changeDir: string;
  readonly planningRoot: string;
  readonly mode: ChangePlanMode;
  readonly specClosureMissing?: readonly string[];
}

export interface ChangeResearchArchiveResult {
  readonly valid: boolean;
  readonly baseline: ResearchArchiveBaseline;
  readonly baseline_hash: string;
  readonly closure_roots: readonly string[];
  readonly closure_entities: readonly string[];
  readonly diagnostics: readonly ResearchArchiveDiagnostic[];
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const HYP_TERMINAL_STATES: ReadonlySet<string> = new Set(['confirmed', 'refuted', 'inconclusive']);
const ANSWER_VERDICTS: ReadonlyMap<string, string> = new Map([
  ['accepted', 'support'],
  ['partial', 'support'],
  ['inconclusive', 'inconclusive'],
]);

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function baselineProblems(baseline: ResearchArchiveBaseline): string[] {
  const problems: string[] = [];
  if (baseline.root.trim() === '') problems.push('baseline root is required');
  const seenPaths = new Set<string>();
  for (const file of baseline.files) {
    if (file.path.trim() === '') {
      problems.push('baseline file path is required');
      continue;
    }
    if (seenPaths.has(file.path)) problems.push(`duplicate baseline path ${file.path}`);
    seenPaths.add(file.path);
  }
  if (problems.length === 0 && baseline.files.length === 0) problems.push('baseline files are required');
  return problems;
}

export function computeResearchArchiveBaselineHash(baseline: ResearchArchiveBaseline): string {
  const problems = baselineProblems(baseline);
  if (problems.length > 0) {
    throw new Error(`invalid research archive baseline: ${problems.join('; ')}`);
  }
  const entries = [...baseline.files]
    .sort((left, right) => comparePaths(left.path, right.path))
    .map((file) => [file.category, file.path, sha256(file.content)] as const);
  return sha256(JSON.stringify([baseline.root, entries]));
}

export function diffResearchArchiveBaselines(
  expected: ResearchArchiveBaseline,
  actual: ResearchArchiveBaseline
): ResearchArchiveBaselineDiff {
  const expectedByPath = new Map(expected.files.map((file) => [file.path, file]));
  const actualByPath = new Map(actual.files.map((file) => [file.path, file]));
  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  for (const [filePath, actualFile] of actualByPath) {
    const expectedFile = expectedByPath.get(filePath);
    if (expectedFile === undefined) {
      added.push(filePath);
    } else if (
      expectedFile.category !== actualFile.category ||
      sha256(expectedFile.content) !== sha256(actualFile.content)
    ) {
      modified.push(filePath);
    }
  }
  for (const filePath of expectedByPath.keys()) {
    if (!actualByPath.has(filePath)) removed.push(filePath);
  }
  added.sort(comparePaths);
  removed.sort(comparePaths);
  modified.sort(comparePaths);
  return { added, removed, modified };
}

export function formatResearchArchiveBaselineDiff(diff: ResearchArchiveBaselineDiff): string {
  const parts: string[] = [];
  if (diff.added.length > 0) parts.push(`added: ${diff.added.join(', ')}`);
  if (diff.removed.length > 0) parts.push(`removed: ${diff.removed.join(', ')}`);
  if (diff.modified.length > 0) parts.push(`modified: ${diff.modified.join(', ')}`);
  return parts.join('; ');
}

function walkBaselineFiles(rootDir: string, predicate: (name: string) => boolean): string[] {
  if (!existsSync(rootDir)) return [];
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (entry.isFile() && predicate(entry.name)) files.push(fullPath);
    }
  };
  walk(rootDir);
  return files.sort(comparePaths);
}

export function collectResearchArchiveBaseline(planningRoot: string): ResearchArchiveBaseline {
  const files: ResearchArchiveBaselineFile[] = [];
  const toRelative = (fullPath: string): string =>
    path.relative(planningRoot, fullPath).split(path.sep).join('/');

  for (const fullPath of walkBaselineFiles(path.join(planningRoot, 'research'), (name) => name.endsWith('.org'))) {
    const content = readFileSync(fullPath, 'utf-8');
    const isDomain = /^[ \t]*#\+DOMAIN_ID:/m.test(content);
    files.push({
      category: isDomain ? 'domain' : 'reasoning',
      path: toRelative(fullPath),
      content,
    });
  }
  for (const fullPath of walkBaselineFiles(path.join(planningRoot, 'specs'), (name) => name.endsWith('.org') || name.endsWith('.md'))) {
    files.push({
      category: 'spec',
      path: toRelative(fullPath),
      content: readFileSync(fullPath, 'utf-8'),
    });
  }
  for (const fullPath of walkBaselineFiles(path.join(planningRoot, 'fsms'), (name) => name.endsWith('.mmd'))) {
    files.push({
      category: 'fsm',
      path: toRelative(fullPath),
      content: readFileSync(fullPath, 'utf-8'),
    });
  }
  files.sort((left, right) => comparePaths(left.path, right.path));
  return { root: planningRoot, files };
}

function diagnostic(
  code: ResearchArchiveDiagnosticCode,
  next: string,
  details: { entityUuid?: string; missing?: string } = {}
): ResearchArchiveDiagnostic {
  return {
    code,
    ...(details.entityUuid === undefined ? {} : { entity_uuid: normalizeUuid(details.entityUuid) }),
    ...(details.missing === undefined ? {} : { missing: details.missing }),
    next,
  };
}

function singleReferenceIds(record: ResearchRecord): string[] {
  const keys =
    record.type === 'CONC'
      ? ['HYP', 'ANSWER_FOR']
      : record.type === 'HYP'
        ? ['QUESTION']
        : record.type === 'EXP'
          ? ['HYP']
          : record.type === 'OBS'
            ? ['EXP']
            : [];
  return keys
    .map((key) => record.properties[key] ?? '')
    .filter((value) => UUID_REGEX.test(value))
    .map(normalizeUuid);
}

function canonicalEntityLookup(graph: ReasoningGraphResult): (value: string) => string | undefined {
  const canonicalByLower = new Map(
    [...graph.entities.keys()].map((entityId) => [normalizeUuid(entityId), entityId])
  );
  return (value: string) => canonicalByLower.get(normalizeUuid(value));
}

function collectClosure(graph: ReasoningGraphResult, roots: readonly string[]): Set<string> {
  const canonicalEntityId = canonicalEntityLookup(graph);
  const neighbors = new Map<string, string[]>();
  const append = (from: string, to: string): void => {
    neighbors.set(from, [...(neighbors.get(from) ?? []), to]);
  };
  for (const relation of graph.relations) {
    const from = canonicalEntityId(relation.from);
    const to = canonicalEntityId(relation.to);
    if (from === undefined || to === undefined) continue;
    if (relation.kind === 'REFUTES') {
      append(to, from);
    } else {
      append(from, to);
    }
  }
  for (const record of graph.entities.values()) {
    const from = canonicalEntityId(record.uuid);
    if (from === undefined) continue;
    for (const to of singleReferenceIds(record).map((value) => canonicalEntityId(value))) {
      if (to !== undefined) append(from, to);
    }
  }

  const visited = new Set(
    roots
      .map((root) => canonicalEntityId(root))
      .filter((entityId): entityId is string => entityId !== undefined)
  );
  const queue = [...visited];
  while (queue.length > 0) {
    const entityId = queue.shift()!;
    const nextIds = neighbors.get(entityId) ?? [];
    for (const nextId of nextIds) {
      const canonical = canonicalEntityId(nextId);
      if (canonical === undefined || visited.has(canonical)) continue;
      visited.add(canonical);
      queue.push(canonical);
    }
  }
  return visited;
}

function propertyList(record: ResearchRecord, key: string): string[] {
  return (record.properties[key] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
    .map(normalizeUuid);
}

function independentJudgment(
  graph: ReasoningGraphResult,
  target: ResearchRecord,
  verdict: string,
  evidenceId?: string
): boolean {
  const canonicalEntityId = canonicalEntityLookup(graph);
  const targetAuthor = target.properties.AUTHOR_ID;
  const evidenceAuthor = evidenceId === undefined
    ? undefined
    : graph.entities.get(canonicalEntityId(evidenceId) ?? normalizeUuid(evidenceId))?.properties.AUTHOR_ID;
  return [...graph.entities.values()].some((record) => {
    if (record.type !== 'JUDGMENT') return false;
    if (record.properties.REVIEW_OF !== undefined) return false;
    const targetId = record.properties.TARGET;
    if (targetId === undefined || canonicalEntityId(targetId) !== canonicalEntityId(target.uuid)) {
      return false;
    }
    if (record.properties.VERDICT !== verdict) return false;
    const judgeId = record.properties.JUDGE_ID;
    if (judgeId === undefined || judgeId === '' || judgeId === targetAuthor || judgeId === evidenceAuthor) {
      return false;
    }
    if (evidenceId === undefined) return true;
    return propertyList(record, 'EVIDENCE').includes(normalizeUuid(evidenceId));
  });
}

function closureDiagnostics(
  graph: ReasoningGraphResult,
  roots: readonly string[],
  visited: ReadonlySet<string>
): ResearchArchiveDiagnostic[] {
  const canonicalEntityId = canonicalEntityLookup(graph);
  const diagnostics: ResearchArchiveDiagnostic[] = [];
  for (const root of roots) {
    const record = graph.entities.get(canonicalEntityId(root) ?? normalizeUuid(root));
    if (record === undefined || record.type !== 'CONC') {
      diagnostics.push(diagnostic(
        'research_archive_closure_open',
        'declare publication roots as CONC or Answer records',
        { entityUuid: root, missing: 'CONC or Answer root' },
      ));
    }
  }

  for (const entityId of visited) {
    const record = graph.entities.get(canonicalEntityId(entityId) ?? entityId);
    if (record === undefined) continue;
    const status = graph.derivedStatuses.get(canonicalEntityId(entityId) ?? entityId);
    if (status?.status !== 'valid') {
      diagnostics.push(diagnostic(
        'research_archive_closure_open',
        'resolve the closure entity status without rewriting immutable records',
        {
          entityUuid: entityId,
          missing: status?.status ?? 'derived status',
        },
      ));
      continue;
    }

    if (record.type === 'EXP' && record.properties.STATE !== 'completed') {
      diagnostics.push(diagnostic(
        'research_archive_closure_open',
        'bind closure experiments to completed non-archived runs',
        { entityUuid: entityId, missing: `EXP state ${record.properties.STATE ?? ''}` },
      ));
    }

    if (record.type === 'HYP') {
      const state = record.properties.STATE ?? '';
      if (!HYP_TERMINAL_STATES.has(state)) {
        diagnostics.push(diagnostic(
          'research_archive_closure_open',
          'settle the closure hypothesis before publishing a conclusion',
          { entityUuid: entityId, missing: `HYP state ${state}` },
        ));
        continue;
      }
      const completedExperiments = graph.relations
        .filter((relation) =>
          relation.kind === 'BY' &&
          canonicalEntityId(relation.from) === canonicalEntityId(record.uuid)
        )
        .map((relation) => graph.entities.get(canonicalEntityId(relation.to) ?? normalizeUuid(relation.to)))
        .filter((candidate): candidate is ResearchRecord =>
          candidate !== undefined &&
          candidate.type === 'EXP' &&
          candidate.properties.STATE === 'completed'
        );
      const [experiment] = completedExperiments;
      if (experiment === undefined) {
        diagnostics.push(diagnostic(
          'research_archive_negative_invalid',
          'retain a completed non-archived experiment for the settled hypothesis',
          { entityUuid: entityId, missing: 'completed non-archived EXP' },
        ));
        continue;
      }
      if (state === 'confirmed' || state === 'refuted') {
        const verdict = state === 'confirmed' ? 'support' : 'refute';
        const hasIndependentJudgment = completedExperiments.some((candidate) =>
          independentJudgment(graph, record, verdict, candidate.uuid)
        );
        if (!hasIndependentJudgment) {
          diagnostics.push(diagnostic(
            'research_archive_negative_invalid',
            'bind an independent judgment with the matching verdict and evidence',
            { entityUuid: entityId, missing: `independent ${verdict} JUDGMENT` },
          ));
        }
      }
      if (
        state === 'confirmed' &&
        graph.relations.some((relation) =>
          relation.kind === 'REFUTES' &&
          canonicalEntityId(relation.to) === canonicalEntityId(record.uuid)
        )
      ) {
        diagnostics.push(diagnostic(
          'research_archive_negative_invalid',
          'reconcile the refutation before publishing a confirmed hypothesis',
          { entityUuid: entityId, missing: 'refutation against confirmed HYP' },
        ));
      }
    }

    if (record.type === 'CONC' && record.properties.ANSWER_FOR !== undefined) {
      const answerKind = record.properties.ANSWER_KIND ?? '';
      const requiredVerdict = ANSWER_VERDICTS.get(answerKind);
      if (requiredVerdict === undefined) {
        diagnostics.push(diagnostic(
          'research_archive_closure_open',
          'declare ANSWER_KIND as accepted, partial, or inconclusive',
          { entityUuid: entityId, missing: 'ANSWER_KIND' },
        ));
        continue;
      }
      if (!independentJudgment(graph, record, requiredVerdict)) {
        diagnostics.push(diagnostic(
          'research_archive_negative_invalid',
          'bind the Answer to its independent judgment verdict',
          { entityUuid: entityId, missing: `independent ${requiredVerdict} JUDGMENT` },
        ));
      }
    }
  }
  return diagnostics;
}

function uniqueDiagnostics(
  diagnostics: readonly ResearchArchiveDiagnostic[]
): ResearchArchiveDiagnostic[] {
  return diagnostics.filter((entry, index) =>
    diagnostics.findIndex((candidate) =>
      candidate.code === entry.code &&
      candidate.entity_uuid === entry.entity_uuid &&
      candidate.missing === entry.missing
    ) === index
  );
}

export function checkResearchArchiveReadiness(
  input: ResearchArchiveReadinessInput
): ResearchArchiveReadinessResult {
  const plan = validateChangePlanMode(input.plan_mode);
  const diagnostics: ResearchArchiveDiagnostic[] = plan.diagnostics.map((entry) =>
    diagnostic(
      'research_archive_plan_mode_invalid',
      entry.next,
      { missing: entry.missing ?? entry.code },
    )
  );
  const researchApplicable = plan.mode === 'research' || plan.mode === 'mixed';
  const roots = input.publication_roots.map(normalizeUuid);
  const passedChecks: ResearchArchiveCheck[] = [];
  let closureEntities: string[] = [];
  const baselineHash = baselineProblems(input.baseline).length === 0
    ? computeResearchArchiveBaselineHash(input.baseline)
    : '';

  if (!plan.valid) {
    return {
      valid: false,
      ...(plan.mode === undefined ? {} : { mode: plan.mode }),
      research_applicable: researchApplicable,
      publication_permitted: false,
      baseline_hash: baselineHash,
      closure_roots: roots,
      closure_entities: [],
      passed_checks: [],
      diagnostics: uniqueDiagnostics(diagnostics),
    };
  }
  passedChecks.push('plan_mode');
  if (!researchApplicable) {
    return {
      valid: true,
      ...(plan.mode === undefined ? {} : { mode: plan.mode }),
      research_applicable: false,
      publication_permitted: false,
      baseline_hash: baselineHash,
      closure_roots: roots,
      closure_entities: [],
      passed_checks: passedChecks,
      diagnostics: [],
    };
  }

  const baselineIssues = baselineProblems(input.baseline);
  if (baselineIssues.length > 0) {
    diagnostics.push(diagnostic(
      'research_archive_baseline_invalid',
      'provide one sorted-able baseline entry per path',
      { missing: baselineIssues.join('; ') },
    ));
  } else if (input.expected_baseline_hash !== baselineHash) {
    diagnostics.push(diagnostic(
      'research_archive_baseline_changed',
      'rerun closure validation against the latest locked baseline',
      { missing: input.expected_baseline_hash },
    ));
  } else {
    passedChecks.push('baseline');
  }

  const graph = validateReasoningGraph(input.documents, input.events ?? []);
  if (!graph.valid) {
    diagnostics.push(diagnostic(
      'research_archive_graph_invalid',
      'fix every graph diagnostic before retrying the archive',
      { missing: [...new Set(graph.diagnostics.map((entry) => entry.code))].join(', ') },
    ));
  } else {
    passedChecks.push('graph');
  }

  if (roots.length === 0) {
    diagnostics.push(diagnostic(
      'research_archive_closure_open',
      'declare at least one published CONC or Answer closure root',
      { missing: 'publication root' },
    ));
  } else if (graph.valid) {
    const visited = collectClosure(graph, roots);
    closureEntities = [...visited].sort(comparePaths);
    const closureIssues = closureDiagnostics(graph, roots, visited);
    diagnostics.push(...closureIssues);
    if (closureIssues.length === 0) passedChecks.push('research_closure');
  }

  if (plan.mode === 'mixed') {
    const missing = input.spec_closure?.missing ?? ['spec closure result'];
    if (missing.length > 0) {
      diagnostics.push(diagnostic(
        'research_archive_spec_closure_open',
        'close the specification delta independently before publishing the generation',
        { missing: missing.join(', ') },
      ));
    } else {
      passedChecks.push('spec_closure');
    }
  }

  const finalDiagnostics = uniqueDiagnostics(diagnostics);
  return {
    valid: finalDiagnostics.length === 0,
    mode: plan.mode,
    research_applicable: true,
    publication_permitted: finalDiagnostics.length === 0,
    baseline_hash: baselineHash,
    closure_roots: roots,
    closure_entities: closureEntities,
    passed_checks: passedChecks,
    diagnostics: finalDiagnostics,
  };
}

function loadResearchFiles(dir: string): {
  documents: ResearchOrgDocument[];
  events: ReasoningEvent[];
  parseErrors: ResearchArchiveDiagnostic[];
} {
  const documents: ResearchOrgDocument[] = [];
  const events: ReasoningEvent[] = [];
  const parseErrors: ResearchArchiveDiagnostic[] = [];
  for (const fullPath of walkBaselineFiles(dir, (name) => name.endsWith('.org') && !name.endsWith('.events.org'))) {
    try {
      documents.push(parseReasoningDocument(readFileSync(fullPath, 'utf-8'), fullPath));
    } catch (error) {
      parseErrors.push(diagnostic(
        'research_archive_graph_invalid',
        'fix the research document syntax and property errors before archiving',
        { missing: error instanceof Error ? error.message : String(error) },
      ));
    }
  }
  for (const fullPath of walkBaselineFiles(dir, (name) => name.endsWith('.events.org'))) {
    try {
      events.push(...parseReasoningEventsDocument(readFileSync(fullPath, 'utf-8'), fullPath));
    } catch (error) {
      parseErrors.push(diagnostic(
        'research_archive_graph_invalid',
        'fix the research event document errors before archiving',
        { missing: error instanceof Error ? error.message : String(error) },
      ));
    }
  }
  return { documents, events, parseErrors };
}

export function validateChangeResearchArchive(
  input: ChangeResearchArchiveInput
): ChangeResearchArchiveResult {
  const baseline = collectResearchArchiveBaseline(input.planningRoot);
  const baselineIssues = baselineProblems(baseline);
  const baselineHash = baselineIssues.length === 0 ? computeResearchArchiveBaselineHash(baseline) : '';
  const diagnostics: ResearchArchiveDiagnostic[] = [];
  if (baselineIssues.length > 0) {
    diagnostics.push(diagnostic(
      'research_archive_baseline_invalid',
      'ensure the declared research root contains at least one readable baseline file',
      { missing: baselineIssues.join('; ') },
    ));
  }

  const globalLoaded = loadResearchFiles(path.join(input.planningRoot, 'research'));
  const localLoaded = loadResearchFiles(path.join(input.changeDir, 'research'));
  diagnostics.push(...globalLoaded.parseErrors, ...localLoaded.parseErrors);

  const localClosureRoots = localLoaded.documents
    .flatMap((doc) => doc.records)
    .filter((record) => record.type === 'CONC')
    .map((record) => normalizeUuid(record.uuid))
    .sort(comparePaths);

  let closureEntities: string[] = [];
  if (globalLoaded.parseErrors.length === 0 && localLoaded.parseErrors.length === 0) {
    const merged = buildMergedResearchView({
      global_documents: globalLoaded.documents,
      local_documents: localLoaded.documents,
      events: [...globalLoaded.events, ...localLoaded.events],
    });
    for (const conflict of merged.conflicts) {
      diagnostics.push(diagnostic(
        'research_archive_graph_invalid',
        'resolve the duplicate entity UUID between global research and the change increment',
        { entityUuid: conflict.entity_uuid, missing: `duplicate UUID across ${conflict.global_path} and ${conflict.local_path}` },
      ));
    }
    if (!merged.graph.valid) {
      diagnostics.push(diagnostic(
        'research_archive_graph_invalid',
        'fix every graph diagnostic before retrying the archive',
        { missing: [...new Set(merged.graph.diagnostics.map((entry) => entry.code))].join(', ') },
      ));
    } else if (localClosureRoots.length > 0) {
      const visited = collectClosure(merged.graph, localClosureRoots);
      closureEntities = [...visited].sort(comparePaths);
      diagnostics.push(...closureDiagnostics(merged.graph, localClosureRoots, visited));
    }
  }

  if (input.mode === 'mixed' && input.specClosureMissing !== undefined && input.specClosureMissing.length > 0) {
    diagnostics.push(diagnostic(
      'research_archive_spec_closure_open',
      'close the specification delta independently before archiving the mixed change',
      { missing: input.specClosureMissing.join(', ') },
    ));
  }

  const finalDiagnostics = uniqueDiagnostics(diagnostics);
  return {
    valid: finalDiagnostics.length === 0,
    baseline,
    baseline_hash: baselineHash,
    closure_roots: localClosureRoots,
    closure_entities: closureEntities,
    diagnostics: finalDiagnostics,
  };
}
