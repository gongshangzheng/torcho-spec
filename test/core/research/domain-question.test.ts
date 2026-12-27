import { describe, expect, it } from 'vitest';
import { RESEARCH_TYP_TODO_VALUE } from '../../../src/core/research/org-entity-model.js';
import {
  parseReasoningDocument,
  validateReasoningGraph,
} from '../../../src/core/research/reasoning-records.js';
import {
  deriveCurrentAnswers,
  projectCompetingHypotheses,
  reuseDomainRecord,
} from '../../../src/core/research/domain-question.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const Q_ROOT = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const Q_A = '11111111-1111-4111-8111-111111111111';
const Q_B = '22222222-2222-4222-8222-222222222222';
const Q_C = '33333333-3333-4333-8333-333333333333';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const HYP_A = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const HYP_B = '89e74372-2cc4-4b41-a0b4-ba5ce3ec6c95';
const CONC_V1 = '4e946e50-068a-4f76-a34a-a2a89c09e5e1';
const CONC_V2 = '4e946e50-068a-4f76-a34a-a2a89c09e5e2';
const CONC_PARTIAL = '4e946e50-068a-4f76-a34a-a2a89c09e5e3';
const CONC_BAD = '4e946e50-068a-4f76-a34a-a2a89c09e5e4';
const J_V1 = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a01';
const J_V2 = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a02';
const J_PARTIAL = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a03';
const J_SELF = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a04';
const J_WRONG_VERDICT = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a05';
const FULL_SCOPE = 'synthetic-noisy-speech@2026-12';
const LOW_SNR_SCOPE = 'synthetic-noisy-speech@2026-12:low-snr';

function header(domainId = DOMAIN_ID, readers = 'owner,research-agent'): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${domainId}`,
    '#+DOMAIN_VERSION: audio-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    `#+DOMAIN_READERS: ${readers}`,
    '',
  ].join('\n');
}

function node(type: string, title: string, props: Record<string, string>): string {
  return [
    `** ${type} ${title}`,
    ':PROPERTIES:',
    ...Object.entries(props).map(([k, v]) => `:${k}: ${v}`),
    ':END:',
  ].join('\n');
}

function qProps(id: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ID: id,
    DOMAIN_ID,
    QUESTION: `Question ${id.slice(0, 8)}`,
    METRIC_REF: DEF_ID,
    STOP_CONDITION: 'Stop at declared threshold.',
    VERSION: '1',
    SCOPE: FULL_SCOPE,
    READERS: 'owner,research-agent',
    ...extra,
  };
}

describe('QUESTION sub-question DAG and competing hypotheses', () => {
  it('accepts a multi-parent acyclic QUESTION DAG and rejects cycles and non-QUESTION targets', () => {
    const validDag = parseReasoningDocument(
      [
        header(),
        node('DEF', 'WER', { ID: DEF_ID, SOURCE: 'artifact:wer@v1', SCOPE: FULL_SCOPE }),
        node('QUESTION', 'Root', qProps(Q_ROOT, { CHILDREN: `${Q_A},${Q_B}` })),
        node('QUESTION', 'Sub A', qProps(Q_A, { PARENTS: Q_ROOT, CHILDREN: Q_C })),
        node('QUESTION', 'Sub B', qProps(Q_B, { PARENTS: Q_ROOT, CHILDREN: Q_C })),
        node('QUESTION', 'Leaf C', qProps(Q_C, { PARENTS: `${Q_A},${Q_B}` })),
      ].join('\n\n'),
      'dag.org'
    );
    expect(validateReasoningGraph([validDag]).diagnostics).toEqual([]);

    const cyclicDag = parseReasoningDocument(
      [
        header(),
        node('QUESTION', 'A', qProps(Q_A, { PARENTS: Q_B })),
        node('QUESTION', 'B', qProps(Q_B, { PARENTS: Q_C })),
        node('QUESTION', 'C', qProps(Q_C, { PARENTS: Q_A })),
      ].join('\n\n'),
      'cycle.org'
    );
    const cyclicResult = validateReasoningGraph([cyclicDag]);
    expect(cyclicResult.valid).toBe(false);
    expect(cyclicResult.diagnostics.some((entry) => entry.code === 'cycle_detected')).toBe(true);

    const wrongTypeDag = parseReasoningDocument(
      [
        header(),
        node('DEF', 'WER', { ID: DEF_ID, SOURCE: 'artifact:wer@v1', SCOPE: FULL_SCOPE }),
        node('QUESTION', 'A', qProps(Q_A, { PARENTS: DEF_ID })),
      ].join('\n\n'),
      'wrong-type.org'
    );
    expect(validateReasoningGraph([wrongTypeDag]).diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'invalid_relation_target', entityId: Q_A }),
      ])
    );
  });

  it('lists competing HYP records side by side without picking a winner', () => {
    const doc = parseReasoningDocument(
      [
        header(),
        node('QUESTION', 'Attention WER question', qProps(Q_ROOT)),
        node('HYP', 'HYP-A disabling cross-frame attention increases WER', {
          ID: HYP_A,
          STATE: 'researching',
          QUESTION: Q_ROOT,
          AUTHOR_ID: 'agent-1',
          SCOPE: FULL_SCOPE,
        }),
        node('HYP', 'HYP-B disabling cross-frame attention causes no significant change', {
          ID: HYP_B,
          STATE: 'open',
          QUESTION: Q_ROOT,
          AUTHOR_ID: 'agent-1',
          SCOPE: FULL_SCOPE,
        }),
      ].join('\n\n'),
      'competing.org'
    );
    const graph = validateReasoningGraph([doc]);
    expect(graph.valid).toBe(true);
    const competing = projectCompetingHypotheses(graph, Q_ROOT);
    expect(competing.question_uuid).toBe(Q_ROOT);
    expect(competing.hypotheses.map((h) => [h.entity_uuid, h.state])).toEqual([
      [HYP_A, 'researching'],
      [HYP_B, 'open'],
    ]);
  });
});

describe('partial Answer, versioning, SUPERSEDES, and independent JUDGMENT', () => {
  it('derives current vs superseded and partial-scope Answers while preserving history', () => {
    const doc = parseReasoningDocument(
      [
        header(),
        node('QUESTION', 'Audio question', qProps(Q_ROOT)),
        node('CONC', 'Old accepted answer', {
          ID: CONC_V1,
          ANSWER_FOR: Q_ROOT,
          ANSWER_KIND: 'accepted',
          VERSION: 'dataset-v1',
          AUTHOR_ID: 'agent-1',
          JUDGMENT: J_V1,
          SCOPE: FULL_SCOPE,
        }),
        node('JUDGMENT', 'V1 judgment', {
          ID: J_V1,
          JUDGE_KIND: 'human',
          JUDGE_ID: 'owner',
          TARGET: CONC_V1,
          VERDICT: 'support',
          SCOPE: FULL_SCOPE,
        }),
        node('CONC', 'New accepted answer superseding v1', {
          ID: CONC_V2,
          ANSWER_FOR: Q_ROOT,
          ANSWER_KIND: 'accepted',
          VERSION: 'dataset-v2',
          SUPERSEDES: CONC_V1,
          AUTHOR_ID: 'agent-1',
          JUDGMENT: J_V2,
          SCOPE: FULL_SCOPE,
        }),
        node('JUDGMENT', 'V2 judgment', {
          ID: J_V2,
          JUDGE_KIND: 'human',
          JUDGE_ID: 'owner',
          TARGET: CONC_V2,
          VERDICT: 'support',
          SCOPE: FULL_SCOPE,
        }),
        node('CONC', 'Partial low-SNR answer', {
          ID: CONC_PARTIAL,
          ANSWER_FOR: Q_ROOT,
          ANSWER_KIND: 'partial',
          VERSION: 'dataset-v2',
          AUTHOR_ID: 'agent-1',
          JUDGMENT: J_PARTIAL,
          SCOPE: LOW_SNR_SCOPE,
        }),
        node('JUDGMENT', 'Partial judgment', {
          ID: J_PARTIAL,
          JUDGE_KIND: 'human',
          JUDGE_ID: 'owner',
          TARGET: CONC_PARTIAL,
          VERDICT: 'support',
          SCOPE: LOW_SNR_SCOPE,
        }),
      ].join('\n\n'),
      'answers.org'
    );
    const graph = validateReasoningGraph([doc]);
    expect(graph.diagnostics).toEqual([]);

    const lowSnrV2 = deriveCurrentAnswers(graph, Q_ROOT, { scope: LOW_SNR_SCOPE, version: 'dataset-v2' });
    expect(lowSnrV2.current.map((a) => a.entity_uuid)).toEqual([CONC_PARTIAL]);
    expect(lowSnrV2.historical).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity_uuid: CONC_V1, status: 'superseded' }),
        expect.objectContaining({ entity_uuid: CONC_V2, status: 'out_of_scope' }),
      ])
    );

    const fullV1 = deriveCurrentAnswers(graph, Q_ROOT, { scope: FULL_SCOPE, version: 'dataset-v1' });
    expect(fullV1.current).toEqual([]);
    expect(fullV1.historical).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity_uuid: CONC_V1, status: 'superseded' }),
        expect.objectContaining({ entity_uuid: CONC_V2, status: 'version_mismatch' }),
      ])
    );
  });

  it('rejects full-scope partial Answer, self-judgment, wrong verdict, and missing JUDGMENT', () => {
    const doc = parseReasoningDocument(
      [
        header(),
        node('QUESTION', 'Audio question', qProps(Q_ROOT)),
        node('CONC', 'Bad partial full-scope', {
          ID: CONC_PARTIAL,
          ANSWER_FOR: Q_ROOT,
          ANSWER_KIND: 'partial',
          AUTHOR_ID: 'agent-1',
          JUDGMENT: J_WRONG_VERDICT,
          SCOPE: FULL_SCOPE,
        }),
        node('JUDGMENT', 'Wrong verdict', {
          ID: J_WRONG_VERDICT,
          JUDGE_KIND: 'human',
          JUDGE_ID: 'owner',
          TARGET: CONC_PARTIAL,
          VERDICT: 'refute',
          SCOPE: FULL_SCOPE,
        }),
        node('CONC', 'Self-judged accepted', {
          ID: CONC_V1,
          ANSWER_FOR: Q_ROOT,
          ANSWER_KIND: 'accepted',
          AUTHOR_ID: 'agent-1',
          JUDGMENT: J_SELF,
          SCOPE: FULL_SCOPE,
        }),
        node('JUDGMENT', 'Self judgment', {
          ID: J_SELF,
          JUDGE_KIND: 'ai',
          JUDGE_ID: 'agent-1',
          TARGET: CONC_V1,
          VERDICT: 'support',
          SCOPE: FULL_SCOPE,
        }),
        node('CONC', 'Missing judgment', {
          ID: CONC_BAD,
          ANSWER_FOR: Q_ROOT,
          ANSWER_KIND: 'accepted',
          AUTHOR_ID: 'agent-1',
          SCOPE: FULL_SCOPE,
        }),
      ].join('\n\n'),
      'bad-answers.org'
    );
    const graph = validateReasoningGraph([doc]);
    expect(graph.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining(['invalid_partial_scope', 'invalid_verdict', 'judge_not_independent'])
    );

    const derived = deriveCurrentAnswers(graph, Q_ROOT);
    expect(derived.current).toEqual([]);
    expect(derived.historical).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity_uuid: CONC_PARTIAL, status: 'invalid', reasons: expect.arrayContaining(['invalid_partial_scope', 'invalid_verdict']) }),
        expect.objectContaining({ entity_uuid: CONC_V1, status: 'invalid', reasons: expect.arrayContaining(['judge_not_independent']) }),
        expect.objectContaining({ entity_uuid: CONC_BAD, status: 'invalid', reasons: expect.arrayContaining(['review_missing']) }),
      ])
    );
  });
});

describe('cross-Change and cross-Domain authorized reuse', () => {
  it('returns target metadata when authorized and refuses without leaking content when unauthorized', () => {
    const ownerOnlyDoc = parseReasoningDocument(
      [
        header(DOMAIN_ID, 'owner'),
        node('QUESTION', 'Private audio metric question title', qProps(Q_ROOT)),
      ].join('\n\n'),
      'owner-domain.org'
    );
    const graph = validateReasoningGraph([ownerOnlyDoc]);

    const allowed = reuseDomainRecord({
      documents: [ownerOnlyDoc],
      graph,
      target_domain_id: DOMAIN_ID,
      target_entity_uuid: Q_ROOT,
      viewer_readers: ['owner'],
      adjudicator: 'owner',
      requested_scope: FULL_SCOPE,
      requested_version: '1',
    });
    expect(allowed).toEqual({
      status: 'authorized',
      entity_uuid: Q_ROOT,
      domain_id: DOMAIN_ID,
      entity_type: 'QUESTION',
      scope: [FULL_SCOPE],
      version: '1',
      validity: 'valid',
      scope_matches: true,
      version_matches: true,
    });

    const denied = reuseDomainRecord({
      documents: [ownerOnlyDoc],
      graph,
      target_domain_id: DOMAIN_ID,
      target_entity_uuid: Q_ROOT,
      viewer_readers: ['research-agent'],
      adjudicator: 'owner',
    });
    expect(denied).toEqual({
      status: 'authorization_missing',
      entity_uuid: Q_ROOT,
      required_permission: 'research.read',
      adjudicator: 'owner',
      missing: 'domain read authorization',
    });
    expect(JSON.stringify(denied)).not.toContain('Private audio metric question title');
  });
});
