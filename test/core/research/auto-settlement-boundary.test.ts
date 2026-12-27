import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  buildCriterionHandoff,
  buildInitialVerifierMessage,
  queryAuthorizedTaskMaterials,
  queryHandoffCriterionMaterial,
  recordCriterionVerdict,
  type AuthenticatedVerifierSession,
  type CriterionHandoff,
} from '../../../src/core/org-task-criterion-handoff.js';
import {
  settleTaskCriterionScripts,
  type CriterionScriptExecutionBoundary,
} from '../../../src/core/org-task-criterion-script.js';
import {
  addOrgTaskCriterion,
  appendOrgTaskEvidence,
  editOrgTaskCriterion,
} from '../../../src/core/parsers/org-task-criterion-writer.js';
import { parseOrgTasksDocument } from '../../../src/core/parsers/org-tasks.js';
import {
  HypothesisFsmError,
  HypothesisStateMachine,
} from '../../../src/core/research/hypothesis-fsm.js';
import {
  parseResearchOrgDocument,
  RESEARCH_TYP_TODO_VALUE,
} from '../../../src/core/research/org-entity-model.js';

const HEADER = [
  '#+TITLE: Tasks',
  '#+TSPEC_TASK_MODEL: workflow-v1',
  '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
].join('\n');

const TASK_ID = 'task-research-settle-1';
const SOURCE_PATH = 'tasks.org';
const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const RECORDED_AT = '2026-12-27T02:00:00.000Z';

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function baseTasksContent(): string {
  return [
    HEADER,
    '* VERIFY Audio research structure check',
    ':PROPERTIES:',
    `:ID: ${TASK_ID}`,
    ':DRIVER: research-worker',
    ':END:',
    'Validate research structure before independent judgment.',
    '',
  ].join('\n');
}

async function writeScript(
  changeDir: string,
  relativePath: string,
  source: string
): Promise<string> {
  const fullPath = path.join(changeDir, 'Scripts', ...relativePath.split('/'));
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, source, 'utf-8');
  await fs.chmod(fullPath, 0o755);
  return sha256(source);
}

function makeVerifierSession(
  handoff: CriterionHandoff,
  overrides: Partial<AuthenticatedVerifierSession> = {}
): AuthenticatedVerifierSession {
  return {
    authenticated: true,
    principalId: 'independent-verifier',
    role: 'verifier',
    sessionId: 'sess-research-001',
    deliveryWriterIds: ['research-worker'],
    authorizedTaskIds: [handoff.taskId],
    currentSnapshotDigest: handoff.snapshotDigest,
    ...overrides,
  };
}

describe('Research auto-settlement and independent verification boundary', () => {
  let tempRoot: string;
  let changeDir: string;
  let worktreeRoot: string;
  let boundary: CriterionScriptExecutionBoundary;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-research-settle-'));
    changeDir = path.join(tempRoot, 'tspec', 'changes', 'audio-research');
    worktreeRoot = path.join(tempRoot, 'worktree');
    await fs.mkdir(path.join(changeDir, 'Scripts'), { recursive: true });
    await fs.mkdir(worktreeRoot, { recursive: true });
    boundary = {
      authorized: true,
      isolated: true,
      worktreeRoot,
      timeoutMs: 5_000,
    };
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('auto-settles structure-check.py pass without substituting for independent HYP JUDGMENT', async () => {
    const scriptVersion = await writeScript(
      changeDir,
      'structure-check.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"结构检查通过"}\')\n'
    );
    const input = { domain: 'audio-attention', scope: 'synthetic-noisy-speech@2026-12' };
    const added = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Structure check',
      body: 'Validate research Org structure.',
      verifier: 'script:structure-check.py',
      input,
    });

    const settled = await settleTaskCriterionScripts({
      content: added.content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary,
      expectedVersions: { [added.entry.id]: scriptVersion },
      recordedAt: RECORDED_AT,
    });

    expect(settled.summary).toMatchObject({
      outcome: 'passed',
      taskState: 'DONE',
      dispatchVerifier: false,
      passedCriterionIds: [added.entry.id],
      pendingJudgmentCriterionIds: [],
    });
    expect(settled.savedEvidences).toEqual([
      expect.objectContaining({
        criterionId: added.entry.id,
        scriptPath: 'structure-check.py',
        scriptVersion,
        inputSha256: sha256(JSON.stringify(input)),
        verdict: 'pass',
        recordedAt: RECORDED_AT,
      }),
    ]);

    const doc = parseResearchOrgDocument(
      [
        `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
        `#+DOMAIN_ID: ${DOMAIN_ID}`,
        '#+DOMAIN_VERSION: research-v1',
        '#+DOMAIN_SCOPE: audio-attention',
        '#+DOMAIN_READERS: owner,reviewer',
        '** QUESTION WER ablation',
        ':PROPERTIES:',
        `:ID: ${QUESTION_ID}`,
        `:DOMAIN_ID: ${DOMAIN_ID}`,
        ':VERSION: 1',
        ':QUESTION: Does cross-frame attention reduce WER?',
        ':METRIC_REF: wer',
        ':STOP_CONDITION: sample threshold reached',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,reviewer',
        ':END:',
        '** HYP Cross-frame attention reduces WER',
        ':PROPERTIES:',
        `:ID: ${HYP_ID}`,
        ':STATE: testing',
        `:QUESTION: ${QUESTION_ID}`,
        ':AUTHOR_ID: research-worker',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,reviewer',
        ':END:',
        '** EXP Completed ablation',
        ':PROPERTIES:',
        `:ID: ${EXP_ID}`,
        ':STATE: completed',
        `:HYP: ${HYP_ID}`,
        ':AUTHOR_ID: research-worker',
        ':VARIABLE: attention.cross_frame.enabled false -> true',
        ':SCOPE: synthetic-noisy-speech@2026-12',
        ':READERS: owner,reviewer',
        ':END:',
      ].join('\n'),
      'audio.org'
    );
    const hyp = doc.records.find((r) => r.type === 'HYP')!;
    const exp = doc.records.find((r) => r.type === 'EXP')!;
    const hypMachine = new HypothesisStateMachine(hyp);
    expect(() =>
      hypMachine.apply('confirm', { experiments: [exp], judgments: [] })
    ).toThrow(HypothesisFsmError);
    expect(hypMachine.state).toBe('testing');
  });

  it('merges review and intelligence into one minimal handoff, exposes shared unowned Evidence, and invalidates stale verdicts', async () => {
    await writeScript(
      changeDir,
      'structure-check.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"pass","evidence":"结构检查通过"}\')\n'
    );
    await writeScript(
      changeDir,
      'review-check.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"review","evidence":"PRIVATE_REVIEW_EVIDENCE"}\')\n'
    );

    let content = baseTasksContent();
    const passCrit = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Structure pass',
      body: 'PRIVATE_PASS_BODY',
      verifier: 'script:structure-check.py',
    });
    content = passCrit.content;

    const reviewCrit = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Boundary review',
      body: 'PRIVATE_REVIEW_BODY',
      verifier: 'script:review-check.py',
      input: { threshold: 1 },
    });
    content = reviewCrit.content;

    const intelCrit = addOrgTaskCriterion({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Independent conclusion review',
      body: 'PRIVATE_INTEL_BODY',
      verifier: 'intelligence',
    });
    content = intelCrit.content;

    content = appendOrgTaskEvidence({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Shared audio manifest',
      body: 'Shared task material without Criterion ownership.',
    }).content;

    const settledV1 = await settleTaskCriterionScripts({
      content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary,
      recordedAt: RECORDED_AT,
    });
    const taskV1 = parseOrgTasksDocument(settledV1.content, SOURCE_PATH).tasks[0].task;
    const handoffV1Result = buildCriterionHandoff({
      taskId: TASK_ID,
      criteria: taskV1.criteriaEntries,
      scriptResults: settledV1.criteriaResults,
      savedEvidences: settledV1.savedEvidences,
    });
    expect(handoffV1Result.ok).toBe(true);
    if (!handoffV1Result.ok) return;

    const handoffV1 = handoffV1Result.handoff;
    expect(handoffV1.pendingCriteria.map((c) => c.id)).toEqual([
      reviewCrit.entry.id,
      intelCrit.entry.id,
    ]);
    const initialMsg = buildInitialVerifierMessage(handoffV1);
    for (const secret of [
      'PRIVATE_PASS_BODY',
      'PRIVATE_REVIEW_BODY',
      'PRIVATE_INTEL_BODY',
      'PRIVATE_REVIEW_EVIDENCE',
      'Shared task material without Criterion ownership.',
      passCrit.entry.id,
    ]) {
      expect(initialMsg.text).not.toContain(secret);
      expect(JSON.stringify(initialMsg)).not.toContain(secret);
    }

    const auth = {
      authenticated: true,
      principalId: 'independent-verifier',
      authorizedTaskIds: [TASK_ID],
    };
    const sharedMaterials = queryAuthorizedTaskMaterials({
      taskId: TASK_ID,
      content: settledV1.content,
      sourcePath: SOURCE_PATH,
      authorization: auth,
    });
    expect(sharedMaterials.map((m) => m.title)).toContain('Shared audio manifest');
    expect(settledV1.content).not.toContain(':CRITERIA_ID:');
    expect(
      queryHandoffCriterionMaterial({
        handoff: handoffV1,
        content: settledV1.content,
        sourcePath: SOURCE_PATH,
        criterionId: reviewCrit.entry.id,
        authorization: auth,
      }).scriptReview?.evidence
    ).toBe('PRIVATE_REVIEW_EVIDENCE');

    const acceptedV1 = recordCriterionVerdict({
      content: settledV1.content,
      sourcePath: SOURCE_PATH,
      handoff: handoffV1,
      criterionSelector: reviewCrit.entry.slug,
      decision: 'accept',
      session: makeVerifierSession(handoffV1),
      idempotencyKey: 'idem-v1-review',
      recordedAt: RECORDED_AT,
    });
    expect(acceptedV1.taskState).toBe('VERIFY');

    const edited = editOrgTaskCriterion({
      content: acceptedV1.content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      selector: reviewCrit.entry.slug,
      input: { threshold: 2 },
    });
    const settledV2 = await settleTaskCriterionScripts({
      content: edited.content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary,
      recordedAt: RECORDED_AT,
    });
    const taskV2 = parseOrgTasksDocument(settledV2.content, SOURCE_PATH).tasks[0].task;
    const handoffV2Result = buildCriterionHandoff({
      taskId: TASK_ID,
      criteria: taskV2.criteriaEntries,
      scriptResults: settledV2.criteriaResults,
      savedEvidences: settledV2.savedEvidences,
    });
    expect(handoffV2Result.ok).toBe(true);
    if (!handoffV2Result.ok) return;
    const handoffV2 = handoffV2Result.handoff;
    expect(handoffV2.snapshotDigest).not.toBe(handoffV1.snapshotDigest);

    expect(() =>
      recordCriterionVerdict({
        content: settledV2.content,
        sourcePath: SOURCE_PATH,
        handoff: handoffV2,
        criterionSelector: intelCrit.entry.slug,
        decision: 'accept',
        session: makeVerifierSession(handoffV1),
        idempotencyKey: 'idem-stale-session',
        recordedAt: RECORDED_AT,
      })
    ).toThrow(/snapshot does not match/);

    const acceptedIntelOnly = recordCriterionVerdict({
      content: settledV2.content,
      sourcePath: SOURCE_PATH,
      handoff: handoffV2,
      criterionSelector: intelCrit.entry.slug,
      decision: 'accept',
      session: makeVerifierSession(handoffV2),
      idempotencyKey: 'idem-v2-intel',
      recordedAt: RECORDED_AT,
    });
    expect(acceptedIntelOnly.taskState).toBe('VERIFY');
    expect(acceptedIntelOnly.completed).toBe(false);
    expect(
      acceptedIntelOnly.resolutions.find((r) => r.criterionId === reviewCrit.entry.id)?.status
    ).toBe('pending');
  }, 20_000);

  it('records malformed verdict error output as execution_error and blocks in VERIFY without dispatch', async () => {
    await writeScript(
      changeDir,
      'bad-verdict.py',
      '#!/usr/bin/env python3\nprint(\'{"verdict":"error","evidence":"bad"}\')\n'
    );
    const added = addOrgTaskCriterion({
      content: baseTasksContent(),
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      title: 'Malformed script',
      body: 'Outputs verdict error.',
      verifier: 'script:bad-verdict.py',
    });
    const settled = await settleTaskCriterionScripts({
      content: added.content,
      sourcePath: SOURCE_PATH,
      taskId: TASK_ID,
      changeDir,
      boundary,
      recordedAt: RECORDED_AT,
    });
    expect(settled.criteriaResults[0]).toMatchObject({
      kind: 'execution_error',
      errorCode: 'invalid_verdict',
    });
    expect(settled.savedEvidences).toEqual([]);
    expect(settled.summary).toMatchObject({
      outcome: 'execution_blocked',
      taskState: 'VERIFY',
      dispatchVerifier: false,
    });
  });
});
