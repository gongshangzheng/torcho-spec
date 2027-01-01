import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  checkResearchArchiveReadiness,
  collectResearchArchiveBaseline,
  computeResearchArchiveBaselineHash,
  diffResearchArchiveBaselines,
  formatResearchArchiveBaselineDiff,
  validateChangeResearchArchive,
  type ResearchArchiveBaseline,
  type ResearchArchiveReadinessInput,
} from '../../../src/core/research/change-archive-guard.js';
import {
  RESEARCH_TYP_TODO_VALUE,
} from '../../../src/core/research/org-entity-model.js';
import {
  parseReasoningDocument,
  type ReasoningEvent,
} from '../../../src/core/research/reasoning-records.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const ANOMALY_ID = '56bda36f-9988-4992-a1c8-48e6f0473ee4';
const ANOMALY_JUDGMENT_ID = '57bda36f-9988-4992-a1c8-48e6f0473ee5';
const CONC_ID = '4e946e50-068a-4f76-a34a-a2a89c09e5e9';
const ANSWER_ID = '4f946e50-068a-4f76-a34a-a2a89c09e5ea';
const ANSWER_JUDGMENT_ID = '5f946e50-068a-4f76-a34a-a2a89c09e5eb';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const UNRELATED_HYP_ID = '6e96e39f-54f2-48b8-97ad-2b8d1d8f8a7c';
const EVENT_ID = 'a1111111-1111-4111-8111-111111111111';
const SECOND_EVENT_ID = 'a2222222-2222-4222-8222-222222222222';

function doc(content: string, sourcePath = 'audio.org'): ReturnType<typeof parseReasoningDocument> {
  const org = [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: audio-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
    content,
  ].join('\n');
  return parseReasoningDocument(org, sourcePath);
}

function node(type: string, title: string, properties: string[]): string {
  return [`** ${type} ${title}`, ':PROPERTIES:', ...properties, ':END:'].join('\n');
}

function baseNodes(hypothesisState: string, extra: string[] = []): ReturnType<typeof parseReasoningDocument> {
  return doc([
    node('QUESTION', 'Does disabling cross-frame attention increase WER?', [
      `:ID: ${QUESTION_ID}`,
      `:DOMAIN_ID: ${DOMAIN_ID}`,
      ':QUESTION: Does disabling cross-frame attention increase WER?',
      `:METRIC_REF: ${DEF_ID}`,
      ':STOP_CONDITION: accept support, refutation, or inconclusive',
      ':VERSION: 1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('DEF', 'Word error rate', [
      `:ID: ${DEF_ID}`,
      ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('AXIOM', 'Fixed corpus', [
      `:ID: ${AXIOM_ID}`,
      ':SOURCE: artifact:dataset-manifest@2026-12',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('HYP', 'Removing cross-frame attention increases WER', [
      `:ID: ${HYP_ID}`,
      `:STATE: ${hypothesisState}`,
      `:QUESTION: ${QUESTION_ID}`,
      `:AUTHOR_ID: research-agent@1`,
      `:BY: ${EXP_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('EXP', 'Cross-frame attention ablation', [
      `:ID: ${EXP_ID}`,
      ':STATE: completed',
      `:HYP: ${HYP_ID}`,
      ':AUTHOR_ID: experiment-runner@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('OBS', 'No WER improvement', [
      `:ID: ${OBS_ID}`,
      ':ATTR: expected',
      `:AUTHOR_ID: research-agent@1`,
      ':SOURCE: artifact:audio-ablation-run@2026-12',
      ':OBSERVED_AT: 2026-12-24T09:00:00Z',
      `:EXP: ${EXP_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('CONC', 'Negative result for cross-frame attention', [
      `:ID: ${CONC_ID}`,
      `:HYP: ${HYP_ID}`,
      `:FROM: ${EXP_ID}`,
      ':AUTHOR_ID: research-agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    node('JUDGMENT', 'Independent negative judgment', [
      `:ID: ${JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${HYP_ID}`,
      `:EVIDENCE: ${EXP_ID}`,
      ':VERDICT: refute',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]),
    ...extra,
  ].join('\n\n'));
}

function event(entityId: string, state?: string, id = EVENT_ID): ReasoningEvent {
  return {
    id,
    entityId,
    revision: 1,
    event: state === undefined ? 'record_created' : 'state_transition',
    ...(state === undefined ? {} : { state }),
  };
}

function baseline(content: string): ResearchArchiveBaseline {
  return {
    root: '/worktree',
    files: [
      { category: 'domain', path: 'research/audio/domain.org', content: 'domain-v1' },
      { category: 'reasoning', path: 'research/audio/records.org', content },
      { category: 'spec', path: 'tspec/specs/audio/spec.org', content: 'spec-v1' },
      { category: 'fsm', path: 'tspec/fsms/hypothesis.mmd', content: 'fsm-v1' },
    ],
  };
}

function readinessInput(overrides: Partial<ResearchArchiveReadinessInput> = {}): ResearchArchiveReadinessInput {
  const documents = [baseNodes('refuted')];
  const archiveBaseline = baseline('records-v1');
  return {
    plan_mode: { metadata: { plan_mode: 'research' }, proposalPresent: false, research_documents: documents },
    documents,
    events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    publication_roots: [CONC_ID],
    baseline: archiveBaseline,
    expected_baseline_hash: computeResearchArchiveBaselineHash(archiveBaseline),
    ...overrides,
  };
}

describe('research archive readiness', () => {
  it('archives refuted and inconclusive research as successful contributions', () => {
    const refuted = checkResearchArchiveReadiness(readinessInput());
    expect(refuted).toMatchObject({
      valid: true,
      mode: 'research',
      research_applicable: true,
      publication_permitted: true,
      diagnostics: [],
    });
    expect(refuted.closure_entities).toEqual([CONC_ID, EXP_ID, HYP_ID, QUESTION_ID].sort());
    expect(refuted.passed_checks).toEqual([
      'plan_mode',
      'baseline',
      'graph',
      'research_closure',
    ]);

    const inconclusiveDocs = [baseNodes('inconclusive')];
    const inconclusive = checkResearchArchiveReadiness(readinessInput({
      documents: inconclusiveDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: inconclusiveDocs,
      },
      events: [event(EXP_ID), event(HYP_ID, 'inconclusive', SECOND_EVENT_ID)],
    }));
    expect(inconclusive.valid).toBe(true);
    expect(inconclusive.diagnostics).toEqual([]);
  });

  it('hashes distinct baselines with ambiguous root and path newlines separately', () => {
    const domainHash = computeResearchArchiveBaselineHash({
      root: '/worktree',
      files: [{ category: 'domain', path: 'a', content: 'c' }],
    });
    const specHash = computeResearchArchiveBaselineHash({
      root: '/worktree',
      files: [{ category: 'spec', path: 'z', content: 'y' }],
    });
    const ambiguous = computeResearchArchiveBaselineHash({
      root: `/worktree\n${domainHash}\t${specHash}`,
      files: [
        { category: 'domain', path: 'a', content: 'c' },
        { category: 'spec', path: 'z', content: 'y' },
      ],
    });
    expect(ambiguous).not.toBe(computeResearchArchiveBaselineHash({
      root: '/worktree',
      files: [
        { category: 'domain', path: 'a', content: 'c' },
        { category: 'spec', path: 'z', content: 'y' },
      ],
    }));
  });

  it('traverses closure with uppercase UUID references', () => {
    const content = [
      node('QUESTION', 'Q', [
        `:ID: ${QUESTION_ID.toUpperCase()}`,
        `:DOMAIN_ID: ${DOMAIN_ID.toUpperCase()}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        `:METRIC_REF: ${DEF_ID.toUpperCase()}`,
        ':STOP_CONDITION: accept support, refutation, or inconclusive',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('DEF', 'WER', [
        `:ID: ${DEF_ID.toUpperCase()}`,
        ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('HYP', 'Removing cross-frame attention increases WER', [
        `:ID: ${HYP_ID.toUpperCase()}`,
        ':STATE: refuted',
        `:QUESTION: ${QUESTION_ID.toUpperCase()}`,
        ':AUTHOR_ID: research-agent@1',
        `:BY: ${EXP_ID.toUpperCase()}`,
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('EXP', 'Ablation', [
        `:ID: ${EXP_ID.toUpperCase()}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID.toUpperCase()}`,
        ':AUTHOR_ID: experiment-runner@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('CONC', 'Negative result', [
        `:ID: ${CONC_ID.toUpperCase()}`,
        `:HYP: ${HYP_ID.toUpperCase()}`,
        `:FROM: ${EXP_ID.toUpperCase()}`,
        ':AUTHOR_ID: research-agent@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('JUDGMENT', 'Independent negative judgment', [
        `:ID: ${JUDGMENT_ID.toUpperCase()}`,
        ':JUDGE_KIND: human',
        ':JUDGE_ID: owner@1',
        `:TARGET: ${HYP_ID.toUpperCase()}`,
        `:EVIDENCE: ${EXP_ID.toUpperCase()}`,
        ':VERDICT: refute',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ].join('\n\n');
    const documents = [doc(content)];
    const result = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: documents,
      },
      publication_roots: [CONC_ID.toUpperCase()],
      events: [event(EXP_ID.toUpperCase()), event(HYP_ID.toUpperCase(), 'refuted', SECOND_EVENT_ID)],
    }));
    expect(result.valid).toBe(true);
    expect(result.closure_entities).toEqual([CONC_ID, EXP_ID, HYP_ID, QUESTION_ID].sort());
  });

  it('rejects a settled hypothesis without a completed experiment and independent judgment', () => {
    const withoutExperiment = baseNodes('refuted').records
      .filter((record) => record.type !== 'EXP' && record.type !== 'JUDGMENT')
      .map((record) => {
        const properties = { ...record.properties };
        if (record.type === 'HYP') delete properties.BY;
        if (record.type === 'OBS') delete properties.EXP;
        if (record.type === 'CONC') delete properties.FROM;
        return { ...record, properties };
      });
    const noExperimentDocs = [{
      sourcePath: 'audio.org',
      domain: baseNodes('refuted').domain,
      records: withoutExperiment,
    }];
    const withoutJudgment = baseNodes('refuted').records.filter((record) => record.type !== 'JUDGMENT');
    const noJudgmentDocs = [{
      sourcePath: 'audio.org',
      domain: baseNodes('refuted').domain,
      records: withoutJudgment,
    }];

    const missingExperiment = checkResearchArchiveReadiness(readinessInput({
      documents: noExperimentDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: noExperimentDocs,
      },
      events: [],
    }));
    expect(missingExperiment.valid).toBe(false);
    expect(missingExperiment.diagnostics).toContainEqual({
      code: 'research_archive_negative_invalid',
      entity_uuid: HYP_ID,
      missing: 'completed non-archived EXP',
      next: 'retain a completed non-archived experiment for the settled hypothesis',
    });

    const missingJudgment = checkResearchArchiveReadiness(readinessInput({
      documents: noJudgmentDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: noJudgmentDocs,
      },
      events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    }));
    expect(missingJudgment.valid).toBe(false);
    expect(missingJudgment.diagnostics).toContainEqual({
      code: 'research_archive_negative_invalid',
      entity_uuid: HYP_ID,
      missing: 'independent refute JUDGMENT',
      next: 'bind an independent judgment with the matching verdict and evidence',
    });
  });

  it('keeps unrelated open hypotheses and pending anomaly reviews outside the closure', () => {
    const unrelated = node('HYP', 'Unrelated open hypothesis', [
      `:ID: ${UNRELATED_HYP_ID}`,
      ':STATE: open',
      `:QUESTION: ${QUESTION_ID}`,
      ':AUTHOR_ID: research-agent@2',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const anomaly = node('OBS', 'Pending anomaly', [
      `:ID: ${ANOMALY_ID}`,
      ':ATTR: anomaly',
      `:AUTHOR_ID: research-agent@1`,
      ':SOURCE: artifact:pending-anomaly@2026-12',
      ':OBSERVED_AT: 2026-12-24T10:00:00Z',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const review = node('JUDGMENT', 'Pending review', [
      `:ID: ${ANOMALY_JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${ANOMALY_ID}`,
      `:REVIEW_OF: ${ANOMALY_ID}`,
      ':VERDICT: review_rejected',
      `:EVIDENCE: ${DEF_ID}`,
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const documents = [baseNodes('refuted', [unrelated, anomaly, review])];
    const result = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: documents,
      },
      events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    }));

    expect(result.valid).toBe(true);
    expect(result.closure_entities).not.toContain(UNRELATED_HYP_ID);
    expect(result.closure_entities).not.toContain(ANOMALY_ID);
    expect(result.closure_entities).not.toContain(ANOMALY_JUDGMENT_ID);
  });

  it('requires fresh validation when the baseline changed', () => {
    const current = baseline('records-v2');
    const expected = computeResearchArchiveBaselineHash(baseline('records-v1'));
    const concurrent = checkResearchArchiveReadiness(readinessInput({
      baseline: current,
      expected_baseline_hash: expected,
    }));
    expect(concurrent.valid).toBe(false);
    expect(concurrent.diagnostics).toContainEqual({
      code: 'research_archive_baseline_changed',
      missing: expected,
      next: 'rerun closure validation against the latest locked baseline',
    });
  });

  it('requires mixed spec closure', () => {
    const documents = [baseNodes('refuted')];
    const mixedMissing = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'mixed' },
        proposalPresent: true,
        research_documents: documents,
        spec_delta_ids: ['audio-spec'],
      },
      spec_closure: { missing: ['scenario evidence'] },
      events: [event(EXP_ID), event(HYP_ID, 'refuted', SECOND_EVENT_ID)],
    }));
    expect(mixedMissing.valid).toBe(false);
    expect(mixedMissing.diagnostics).toContainEqual({
      code: 'research_archive_spec_closure_open',
      missing: 'scenario evidence',
      next: 'close the specification delta independently before publishing the generation',
    });
  });

  it('lists exact added, removed, and modified baseline files when diffing baselines', () => {
    const previous = baseline('records-v1');
    const edited: ResearchArchiveBaseline = {
      root: previous.root,
      files: [
        ...previous.files.filter((file) => file.path !== 'tspec/fsms/hypothesis.mmd').map((file) =>
          file.path === 'research/audio/records.org'
            ? { ...file, content: 'records-hand-edited' }
            : file
        ),
        { category: 'domain', path: 'research/audio/extra.org', content: 'extra-domain' },
      ],
    };
    const diff = diffResearchArchiveBaselines(previous, edited);
    expect(diff).toEqual({
      added: ['research/audio/extra.org'],
      removed: ['tspec/fsms/hypothesis.mmd'],
      modified: ['research/audio/records.org'],
    });
    expect(formatResearchArchiveBaselineDiff(diff)).toBe(
      'added: research/audio/extra.org; removed: tspec/fsms/hypothesis.mmd; modified: research/audio/records.org'
    );
  });
});

describe('research archive multi-experiment and inconclusive Answer closure', () => {
  const SECOND_EXP_ID = '912f945b-5180-4cf6-a52f-970c763f6f43';
  const THIRD_EVENT_ID = 'a3333333-3333-4333-8333-333333333333';

  it('accepts a refuted HYP whose independent judgment cites the second completed experiment', () => {
    const content = [
      node('QUESTION', 'Does disabling cross-frame attention increase WER?', [
        `:ID: ${QUESTION_ID}`,
        `:DOMAIN_ID: ${DOMAIN_ID}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        `:METRIC_REF: ${DEF_ID}`,
        ':STOP_CONDITION: accept support, refutation, or inconclusive',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('DEF', 'Word error rate', [
        `:ID: ${DEF_ID}`,
        ':SOURCE: repo:asr-eval:docs/wer.org@audio-v1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('HYP', 'Removing cross-frame attention increases WER', [
        `:ID: ${HYP_ID}`,
        ':STATE: refuted',
        `:QUESTION: ${QUESTION_ID}`,
        ':AUTHOR_ID: research-agent@1',
        `:BY: ${EXP_ID},${SECOND_EXP_ID}`,
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('EXP', 'Initial ablation', [
        `:ID: ${EXP_ID}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID}`,
        ':AUTHOR_ID: experiment-runner@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('EXP', 'Replication ablation', [
        `:ID: ${SECOND_EXP_ID}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID}`,
        ':AUTHOR_ID: experiment-runner@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('CONC', 'Negative result backed by second run', [
        `:ID: ${CONC_ID}`,
        `:HYP: ${HYP_ID}`,
        `:FROM: ${SECOND_EXP_ID}`,
        ':AUTHOR_ID: research-agent@1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
      node('JUDGMENT', 'Independent negative judgment citing second run', [
        `:ID: ${JUDGMENT_ID}`,
        ':JUDGE_KIND: human',
        ':JUDGE_ID: owner@1',
        `:TARGET: ${HYP_ID}`,
        `:EVIDENCE: ${SECOND_EXP_ID}`,
        ':VERDICT: refute',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ].join('\n\n');
    const documents = [doc(content)];
    const result = checkResearchArchiveReadiness(readinessInput({
      documents,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: documents,
      },
      events: [
        event(EXP_ID, undefined, EVENT_ID),
        event(SECOND_EXP_ID, undefined, SECOND_EVENT_ID),
        event(HYP_ID, 'refuted', THIRD_EVENT_ID),
      ],
    }));
    expect(result.valid).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });

  it('validates inconclusive Answer CONC verdict matching without rewriting to confirmed or refuted', () => {
    const answerNode = node('CONC', 'Inconclusive audio answer', [
      `:ID: ${ANSWER_ID}`,
      `:HYP: ${HYP_ID}`,
      `:FROM: ${EXP_ID}`,
      `:ANSWER_FOR: ${QUESTION_ID}`,
      ':ANSWER_KIND: inconclusive',
      ':AUTHOR_ID: research-agent@1',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const matchingJudgment = node('JUDGMENT', 'Independent inconclusive answer judgment', [
      `:ID: ${ANSWER_JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${ANSWER_ID}`,
      `:EVIDENCE: ${EXP_ID}`,
      ':VERDICT: inconclusive',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const okDocs = [baseNodes('inconclusive', [answerNode, matchingJudgment])];
    const ok = checkResearchArchiveReadiness(readinessInput({
      documents: okDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: okDocs,
      },
      publication_roots: [ANSWER_ID],
      events: [event(EXP_ID), event(HYP_ID, 'inconclusive', SECOND_EVENT_ID)],
    }));
    expect(ok.valid).toBe(true);

    const mismatchedJudgment = node('JUDGMENT', 'Wrong verdict judgment', [
      `:ID: ${ANSWER_JUDGMENT_ID}`,
      ':JUDGE_KIND: human',
      ':JUDGE_ID: owner@1',
      `:TARGET: ${ANSWER_ID}`,
      `:EVIDENCE: ${EXP_ID}`,
      ':VERDICT: support',
      ':SCOPE: synthetic-noisy-speech@2026-12',
      ':READERS: owner,research-agent',
    ]);
    const badDocs = [baseNodes('inconclusive', [answerNode, mismatchedJudgment])];
    const bad = checkResearchArchiveReadiness(readinessInput({
      documents: badDocs,
      plan_mode: {
        metadata: { plan_mode: 'research' },
        proposalPresent: false,
        research_documents: badDocs,
      },
      publication_roots: [ANSWER_ID],
      events: [event(EXP_ID), event(HYP_ID, 'inconclusive', SECOND_EVENT_ID)],
    }));
    expect(bad.valid).toBe(false);
    expect(bad.diagnostics).toContainEqual({
      code: 'research_archive_negative_invalid',
      entity_uuid: ANSWER_ID,
      missing: 'independent inconclusive JUDGMENT',
      next: 'bind the Answer to its independent judgment verdict',
    });
  });
});

describe('validateChangeResearchArchive on disk', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('collects domain, reasoning, spec, and fsm baseline files and detects duplicate UUID conflicts', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-archive-guard-disk-'));
    tempRoots.push(root);
    const planningRoot = path.join(root, 'tspec');
    const changeDir = path.join(planningRoot, 'changes', 'dup-study');
    fs.mkdirSync(path.join(planningRoot, 'research'), { recursive: true });
    fs.mkdirSync(path.join(planningRoot, 'specs', 'audio'), { recursive: true });
    fs.mkdirSync(path.join(planningRoot, 'fsms'), { recursive: true });
    fs.mkdirSync(path.join(changeDir, 'research'), { recursive: true });

    const domainDoc = [
      `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
      `#+DOMAIN_ID: ${DOMAIN_ID}`,
      '#+DOMAIN_VERSION: audio-v1',
      '#+DOMAIN_SCOPE: audio-attention',
      '#+DOMAIN_READERS: owner,research-agent',
      '',
      node('QUESTION', 'Global question', [
        `:ID: ${QUESTION_ID}`,
        `:DOMAIN_ID: ${DOMAIN_ID}`,
        ':QUESTION: Does disabling cross-frame attention increase WER?',
        ':METRIC_REF: wer',
        ':STOP_CONDITION: support, refutation, or inconclusive',
        ':VERSION: 1',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,research-agent',
      ]),
    ].join('\n');
    fs.writeFileSync(path.join(planningRoot, 'research', 'audio.org'), domainDoc, 'utf-8');
    fs.writeFileSync(path.join(planningRoot, 'specs', 'audio', 'spec.org'), '* Purpose\nAudio.\n', 'utf-8');
    fs.writeFileSync(path.join(planningRoot, 'fsms', 'audio.mmd'), 'stateDiagram-v2\n  [*] --> A\n', 'utf-8');
    fs.writeFileSync(path.join(changeDir, 'research', 'dup.org'), domainDoc, 'utf-8');

    const collected = collectResearchArchiveBaseline(planningRoot);
    expect(collected.files.map((file) => [file.category, file.path])).toEqual([
      ['fsm', 'fsms/audio.mmd'],
      ['domain', 'research/audio.org'],
      ['spec', 'specs/audio/spec.org'],
    ]);

    const result = validateChangeResearchArchive({
      changeDir,
      planningRoot,
      mode: 'research',
    });
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some((entry) => entry.code === 'research_archive_graph_invalid')).toBe(true);
    expect(result.diagnostics.some((entry) => entry.missing?.includes('duplicate UUID'))).toBe(true);
  });
});
