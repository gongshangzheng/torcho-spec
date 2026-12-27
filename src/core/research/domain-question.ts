import type { ResearchEntityType, ResearchOrgDocument, ResearchRecord } from './org-entity-model.js';
import type { DerivedRecordStatus, ReasoningGraphResult } from './reasoning-records.js';

export interface CompetingHypothesisProjection {
  readonly entity_uuid: string;
  readonly state: string;
  readonly scope: readonly string[];
  readonly source?: ResearchRecord['source'];
  readonly derived_status: DerivedRecordStatus['status'];
}

export interface CompetingHypothesesResult {
  readonly question_uuid: string;
  readonly hypotheses: readonly CompetingHypothesisProjection[];
}

export type AnswerApplicabilityStatus =
  | 'current'
  | 'superseded'
  | 'out_of_scope'
  | 'version_mismatch'
  | 'invalid';

export type AnswerRejectionReason =
  | 'review_missing'
  | 'judge_not_independent'
  | 'invalid_verdict'
  | 'missing_author_id'
  | 'invalid_partial_scope'
  | 'superseded'
  | 'scope_mismatch'
  | 'version_mismatch'
  | 'needs_reverification';

export interface AnswerProjection {
  readonly entity_uuid: string;
  readonly answer_for: string;
  readonly answer_kind: 'accepted' | 'partial' | 'inconclusive';
  readonly scope: readonly string[];
  readonly version?: string;
  readonly judgment_uuid?: string;
  readonly supersedes: readonly string[];
  readonly status: AnswerApplicabilityStatus;
  readonly reasons: readonly AnswerRejectionReason[];
}

export interface CurrentAnswersResult {
  readonly question_uuid: string;
  readonly current: readonly AnswerProjection[];
  readonly historical: readonly AnswerProjection[];
}

export interface DomainReuseRequest {
  readonly documents: readonly ResearchOrgDocument[];
  readonly graph: ReasoningGraphResult;
  readonly target_domain_id: string;
  readonly target_entity_uuid: string;
  readonly viewer_readers: readonly string[];
  readonly adjudicator: string;
  readonly requested_scope?: string;
  readonly requested_version?: string;
}

export type DomainReuseResult =
  | {
      readonly status: 'authorized';
      readonly entity_uuid: string;
      readonly domain_id: string;
      readonly entity_type: ResearchEntityType;
      readonly scope: readonly string[];
      readonly version?: string;
      readonly validity: DerivedRecordStatus['status'];
      readonly scope_matches: boolean;
      readonly version_matches: boolean;
    }
  | {
      readonly status: 'authorization_missing';
      readonly entity_uuid: string;
      readonly required_permission: 'research.read';
      readonly adjudicator: string;
      readonly missing: string;
    }
  | {
      readonly status: 'not_found';
      readonly entity_uuid: string;
    };

function normalizeUuid(value: string): string {
  return value.toLowerCase();
}

function parseUuidList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Returns every HYP referencing the given QUESTION side by side without
 * choosing a single winner or copying HYP state onto the QUESTION.
 */
export function projectCompetingHypotheses(
  graph: ReasoningGraphResult,
  questionUuid: string
): CompetingHypothesesResult {
  const targetId = normalizeUuid(questionUuid);
  const hypotheses: CompetingHypothesisProjection[] = [];
  for (const [id, record] of graph.entities) {
    if (record.type !== 'HYP') continue;
    if ((record.properties.QUESTION ?? '').toLowerCase() !== targetId) continue;
    hypotheses.push({
      entity_uuid: id,
      state: record.properties.STATE ?? '',
      scope: record.scope,
      ...(record.source === undefined ? {} : { source: record.source }),
      derived_status: graph.derivedStatuses.get(id)?.status ?? 'valid',
    });
  }
  return { question_uuid: targetId, hypotheses };
}

/**
 * Derives current applicable and historical CONC Answers for a QUESTION from
 * scope, version, independent JUDGMENT validity, SUPERSEDES links, and derived
 * refutation status without mutating any stored record.
 */
export function deriveCurrentAnswers(
  graph: ReasoningGraphResult,
  questionUuid: string,
  options: { readonly scope?: string; readonly version?: string } = {}
): CurrentAnswersResult {
  const targetId = normalizeUuid(questionUuid);
  const question = graph.entities.get(targetId);
  const candidates: ResearchRecord[] = [];
  for (const record of graph.entities.values()) {
    if (record.type !== 'CONC') continue;
    if ((record.properties.ANSWER_FOR ?? '').toLowerCase() !== targetId) continue;
    candidates.push(record);
  }

  const supersededIds = new Set<string>();
  const validSupersedingCandidates = new Map<string, readonly string[]>();

  const validateAnswer = (record: ResearchRecord): {
    readonly validReasons: AnswerRejectionReason[];
    readonly judgmentUuid?: string;
    readonly answerKind: 'accepted' | 'partial' | 'inconclusive';
    readonly supersedes: readonly string[];
  } => {
    const id = normalizeUuid(record.uuid);
    const reasons: AnswerRejectionReason[] = [];
    const rawKind = record.properties.ANSWER_KIND;
    const answerKind: 'accepted' | 'partial' | 'inconclusive' =
      rawKind === 'partial' || rawKind === 'inconclusive' ? rawKind : 'accepted';
    const supersedes = parseUuidList(record.properties.SUPERSEDES);

    if (graph.derivedStatuses.get(id)?.status === 'needs_reverification') {
      reasons.push('needs_reverification');
    }

    if (answerKind === 'partial' && question?.type === 'QUESTION') {
      const qScope = new Set(question.scope);
      const aScope = new Set(record.scope);
      if (aScope.size === qScope.size && [...qScope].every((s) => aScope.has(s))) {
        reasons.push('invalid_partial_scope');
      }
    }

    const explicitJudgmentId = record.properties.JUDGMENT
      ? normalizeUuid(record.properties.JUDGMENT)
      : undefined;
    const judgment =
      explicitJudgmentId !== undefined
        ? graph.entities.get(explicitJudgmentId)
        : [...graph.entities.values()].find(
            (entry) =>
              entry.type === 'JUDGMENT' &&
              (entry.properties.TARGET ?? '').toLowerCase() === id
          );

    if (!judgment || judgment.type !== 'JUDGMENT') {
      reasons.push('review_missing');
      return { validReasons: reasons, judgmentUuid: explicitJudgmentId, answerKind, supersedes };
    }

    const concAuthor = record.properties.AUTHOR_ID;
    if (!concAuthor) {
      reasons.push('missing_author_id');
    } else if (judgment.properties.JUDGE_ID === concAuthor) {
      reasons.push('judge_not_independent');
    }

    const expectedVerdict = answerKind === 'inconclusive' ? 'inconclusive' : 'support';
    if (judgment.properties.VERDICT !== expectedVerdict) {
      reasons.push(judgment.properties.VERDICT === undefined ? 'review_missing' : 'invalid_verdict');
    }

    return {
      validReasons: reasons,
      judgmentUuid: normalizeUuid(judgment.uuid),
      answerKind,
      supersedes,
    };
  };

  const evaluated = candidates.map((record) => ({
    record,
    id: normalizeUuid(record.uuid),
    ...validateAnswer(record),
  }));

  for (const item of evaluated) {
    if (item.validReasons.length > 0) continue;
    validSupersedingCandidates.set(item.id, item.supersedes);
  }
  for (const targets of validSupersedingCandidates.values()) {
    for (const target of targets) {
      supersededIds.add(target);
    }
  }

  const current: AnswerProjection[] = [];
  const historical: AnswerProjection[] = [];
  for (const item of evaluated) {
    const version = item.record.properties.VERSION;
    const reasons: AnswerRejectionReason[] = [...item.validReasons];
    let status: AnswerApplicabilityStatus = 'current';

    if (reasons.length > 0) {
      status = 'invalid';
    } else if (supersededIds.has(item.id)) {
      status = 'superseded';
      reasons.push('superseded');
    } else if (options.version !== undefined && version !== options.version) {
      status = 'version_mismatch';
      reasons.push('version_mismatch');
    } else if (options.scope !== undefined && !item.record.scope.includes(options.scope)) {
      status = 'out_of_scope';
      reasons.push('scope_mismatch');
    }

    const projection: AnswerProjection = {
      entity_uuid: item.id,
      answer_for: targetId,
      answer_kind: item.answerKind,
      scope: item.record.scope,
      ...(version === undefined ? {} : { version }),
      ...(item.judgmentUuid === undefined ? {} : { judgment_uuid: item.judgmentUuid }),
      supersedes: item.supersedes,
      status,
      reasons,
    };
    if (status === 'current') {
      current.push(projection);
    } else {
      historical.push(projection);
    }
  }

  return { question_uuid: targetId, current, historical };
}

/**
 * Authorizes cross-Change / cross-Domain UUID reuse without exposing target
 * title or body when the viewer lacks read access.
 */
export function reuseDomainRecord(input: DomainReuseRequest): DomainReuseResult {
  const domainId = normalizeUuid(input.target_domain_id);
  const entityId = normalizeUuid(input.target_entity_uuid);
  const viewer = new Set(input.viewer_readers);

  const owningDoc = input.documents.find(
    (doc) => doc.domain?.domainId.toLowerCase() === domainId &&
      doc.records.some((record) => record.uuid.toLowerCase() === entityId)
  );
  if (!owningDoc || !owningDoc.domain) {
    return { status: 'not_found', entity_uuid: entityId };
  }

  const domainReaders = owningDoc.domain.domainReaders;
  if (!domainReaders.some((reader) => viewer.has(reader))) {
    return {
      status: 'authorization_missing',
      entity_uuid: entityId,
      required_permission: 'research.read',
      adjudicator: input.adjudicator,
      missing: 'domain read authorization',
    };
  }

  const record = owningDoc.records.find((entry) => entry.uuid.toLowerCase() === entityId)!;
  const effectiveReaders =
    record.readers.length === 0
      ? domainReaders
      : record.readers.filter((reader) => domainReaders.includes(reader));
  if (!effectiveReaders.some((reader) => viewer.has(reader))) {
    return {
      status: 'authorization_missing',
      entity_uuid: entityId,
      required_permission: 'research.read',
      adjudicator: input.adjudicator,
      missing: 'entity read authorization',
    };
  }

  const version = record.properties.VERSION;
  return {
    status: 'authorized',
    entity_uuid: entityId,
    domain_id: domainId,
    entity_type: record.type,
    scope: record.scope,
    ...(version === undefined ? {} : { version }),
    validity: input.graph.derivedStatuses.get(entityId)?.status ?? 'valid',
    scope_matches: input.requested_scope === undefined || record.scope.includes(input.requested_scope),
    version_matches: input.requested_version === undefined || version === input.requested_version,
  };
}
