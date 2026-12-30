import { describe, expect, it } from 'vitest';
import {
  buildKernelRequest,
  computeAxiomListHash,
  computeKernelSnapshotHash,
  deriveJudgmentIndependence,
  failClosedEngineResponse,
  LEAN_KERNEL_CONTRACT_VERSION,
  validateKernelRequest,
  validateKernelResponse,
  type LeanKernelDiagnosticCode,
  type LeanKernelSnapshotPayload,
} from '../../../src/core/research/lean-kernel-contract.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const HYP_2_ID = '89e74372-2cc4-4b41-a0b4-ba5ce3ec6c95';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const EXP_2_ID = '912f945b-5180-4cf6-a52f-970c763f6f43';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const EVENT_ID = 'a1111111-1111-4111-8111-111111111111';
const REL_ID = 'b1111111-1111-4111-8111-111111111111';
const VER_ID = 'c1111111-1111-4111-8111-111111111111';
const RULESET_HASH = 'a'.repeat(64);
const ARTIFACT_HASH = 'b'.repeat(64);
const AXIOM_HASH = 'c'.repeat(64);

function audioPayload(overrides: Partial<LeanKernelSnapshotPayload> = {}): LeanKernelSnapshotPayload {
  return {
    contract_version: LEAN_KERNEL_CONTRACT_VERSION,
    engine: 'lean',
    engine_version: '4.12.0',
    deployment_manifest: {
      manifest_id: 'lean-4.12-pinned',
      engine: 'lean',
      engine_version: '4.12.0',
      ruleset_hash: RULESET_HASH,
      artifact_hash: ARTIFACT_HASH,
    },
    ruleset_hash: RULESET_HASH,
    entities: [
      {
        id: QUESTION_ID,
        type: 'QUESTION',
        domain_id: DOMAIN_ID,
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
        metadata: { title: 'Cross-frame attention WER question' },
      },
      {
        id: HYP_ID,
        type: 'HYP',
        state: 'researching',
        author_id: 'research-agent@1',
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
        metadata: {
          title: 'Removing cross-frame attention increases WER',
          description: 'Audio ablation hypothesis prose',
        },
      },
      {
        id: EXP_ID,
        type: 'EXP',
        state: 'planned',
        author_id: 'research-agent@1',
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
        metadata: { title: 'Audio attention layer ablation experiment' },
      },
      {
        id: JUDGMENT_ID,
        type: 'JUDGMENT',
        judge_kind: 'program',
        judge_id: 'acceptance-verifier@1',
        target: HYP_ID,
        evidence: [EXP_ID],
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'audio-acceptance-v1',
        metadata: { title: 'Draft judgment skeleton' },
      },
    ],
    events: [
      {
        id: EVENT_ID,
        entity_id: HYP_ID,
        revision: 1,
        event: 'create_hypothesis',
        state: 'researching',
      },
    ],
    relations: [
      {
        id: REL_ID,
        kind: 'BY',
        from: HYP_ID,
        to: EXP_ID,
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
      },
    ],
    verification: [],
    axioms: [
      {
        id: 'eval_set_identifiable',
        declared_by: 'owner',
        source: 'repo:asr-eval:docs/evaluation-spec.org@2a0f4baa',
        scope: ['synthetic-noisy-speech@2026-12'],
        content_hash: AXIOM_HASH,
      },
    ],
    queries: [
      {
        id: 'q-structure',
        rule_id: 'relation_types',
        required_axioms: ['eval_set_identifiable'],
        scope: ['synthetic-noisy-speech@2026-12'],
      },
    ],
    options: {
      timeout_ms: 5000,
      fail_closed: true,
    },
    ...overrides,
  };
}

function candidatePayload(engine: 'lean' | 'datalog'): LeanKernelSnapshotPayload {
  const engineVersion = engine === 'lean' ? '4.12.0' : 'souffle-2.4';
  return audioPayload({
    engine,
    engine_version: engineVersion,
    deployment_manifest: {
      manifest_id: `${engine}-${engineVersion}-pinned`,
      engine,
      engine_version: engineVersion,
      ruleset_hash: RULESET_HASH,
      artifact_hash: ARTIFACT_HASH,
    },
  });
}

function confirmablePayload(
  engine: 'lean' | 'datalog',
  expState: 'planned' | 'completed' | 'archived' = 'completed'
): LeanKernelSnapshotPayload {
  const base = candidatePayload(engine);
  return {
    ...base,
    entities: base.entities.map((entity) => {
      if (entity.id === EXP_ID) return { ...entity, state: expState };
      if (entity.id === JUDGMENT_ID && entity.type === 'JUDGMENT') {
        return { ...entity, verdict: 'support' };
      }
      return entity;
    }),
    verification: [
      {
        id: VER_ID,
        target_id: HYP_ID,
        exp_id: EXP_ID,
        judgment_id: JUDGMENT_ID,
        authorization_ref: 'auth-1',
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
      },
    ],
    queries: [
      {
        id: 'q-confirm',
        rule_id: 'hyp_confirm',
        target_id: HYP_ID,
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
      },
    ],
  };
}

describe('structured JSON kernel interface', () => {
  it('accepts the audio attention ablation draft skeleton and checks declared rules', () => {
    const request = buildKernelRequest(audioPayload());
    const response = validateKernelRequest(request, {
      expectedAxiomListHash: computeAxiomListHash(request.axioms),
    });

    expect(response.accepted).toBe(true);
    expect(response.diagnostics).toEqual([]);
    expect(response.engine_version).toBe('4.12.0');
    expect(response.axiom_audit.passed).toBe(true);
    expect(response.checked_rules).toContain('relation_types');
    expect(response.checked_rules).toContain('axiom_audit');
  });

  it('rejects undeclared metadata keys outside title and description', () => {
    const payload = audioPayload();
    const request = buildKernelRequest(payload);
    const tampered = {
      ...request,
      entities: request.entities.map((entity) =>
        entity.id === HYP_ID
          ? { ...entity, metadata: { title: 'x', extra_field: 'not allowed' } }
          : entity
      ),
    };
    const response = validateKernelRequest(tampered);
    expect(response.accepted).toBe(false);
    expect(response.diagnostics.some((d) => d.code === 'unknown_metadata_key')).toBe(true);
  });

  it('returns identical snapshot hash and validation results when only title and description differ', () => {
    const firstPayload = audioPayload();
    const secondPayload: LeanKernelSnapshotPayload = {
      ...firstPayload,
      entities: firstPayload.entities.map((entity) =>
        entity.id === HYP_ID
          ? {
              ...entity,
              metadata: {
                title: 'Completely rewritten display title',
                description: 'Different prose description claiming experiment already passed',
              },
            }
          : entity
      ),
    };

    const hashA = computeKernelSnapshotHash(firstPayload);
    const hashB = computeKernelSnapshotHash(secondPayload);
    expect(hashA).toBe(hashB);

    const resA = validateKernelRequest(buildKernelRequest(firstPayload));
    const resB = validateKernelRequest(buildKernelRequest(secondPayload));
    expect(resA.accepted).toBe(resB.accepted);
    expect(resA.diagnostics).toEqual(resB.diagnostics);
    expect(resA.axiom_audit).toEqual(resB.axiom_audit);
  });

  it('changes snapshot hash when entity UUID or relation endpoint changes despite identical display text', () => {
    const base = audioPayload();
    const baseHash = computeKernelSnapshotHash(base);

    const diffEntityUuid = audioPayload({
      entities: base.entities.map((entity) =>
        entity.id === HYP_ID ? { ...entity, id: HYP_2_ID } : entity
      ),
    });
    expect(computeKernelSnapshotHash(diffEntityUuid)).not.toBe(baseHash);

    const diffRelationEndpoint = audioPayload({
      relations: base.relations.map((rel) => ({ ...rel, to: EXP_2_ID })),
    });
    expect(computeKernelSnapshotHash(diffRelationEndpoint)).not.toBe(baseHash);

    const diffRevision = audioPayload({
      events: base.events.map((event) => ({ ...event, revision: 2 })),
    });
    expect(computeKernelSnapshotHash(diffRevision)).not.toBe(baseHash);
  });
});

describe('JUDGMENT JSON contract', () => {
  it('derives independence strictly from judge_id vs target author_id and rejects injected ownership fields', () => {
    const payload = audioPayload();
    const hyp = payload.entities.find((e) => e.id === HYP_ID)!;
    const judgment = payload.entities.find((e) => e.id === JUDGMENT_ID)!;
    if (judgment.type !== 'JUDGMENT') expect.unreachable();

    expect(deriveJudgmentIndependence(judgment, hyp)).toEqual({ ok: true, independent: true });
    expect(
      deriveJudgmentIndependence({ ...judgment, judge_id: 'research-agent@1' }, hyp)
    ).toEqual({ ok: true, independent: false });
    expect(
      deriveJudgmentIndependence(judgment, { ...hyp, author_id: undefined })
    ).toMatchObject({ ok: false, code: 'missing_author_id' });

    const request = buildKernelRequest(payload);
    const withAuthorOnJudgment = {
      ...request,
      entities: request.entities.map((entity) =>
        entity.id === JUDGMENT_ID ? { ...entity, author_id: 'someone' } : entity
      ),
    };
    expect(validateKernelRequest(withAuthorOnJudgment).accepted).toBe(false);

    const withIndependenceOnJudgment = {
      ...request,
      entities: request.entities.map((entity) =>
        entity.id === JUDGMENT_ID ? { ...entity, independence: true } : entity
      ),
    };
    expect(validateKernelRequest(withIndependenceOnJudgment).accepted).toBe(false);
  });

  it('rejects non-independent judgment on hyp_confirm', () => {
    const base = audioPayload();
    const request = buildKernelRequest({
      ...base,
      entities: base.entities.map((entity) => {
        if (entity.id === EXP_ID) return { ...entity, state: 'completed' };
        if (entity.id === JUDGMENT_ID && entity.type === 'JUDGMENT') {
          return { ...entity, judge_id: 'research-agent@1', verdict: 'support' };
        }
        return entity;
      }),
      verification: [
        {
          id: VER_ID,
          target_id: HYP_ID,
          exp_id: EXP_ID,
          judgment_id: JUDGMENT_ID,
          authorization_ref: 'auth-1',
          scope: ['synthetic-noisy-speech@2026-12'],
          version: 'v1',
        },
      ],
      queries: [
        {
          id: 'q-confirm',
          rule_id: 'hyp_confirm',
          target_id: HYP_ID,
          scope: ['synthetic-noisy-speech@2026-12'],
          version: 'v1',
        },
      ],
    });
    const response = validateKernelRequest(request);
    expect(response.accepted).toBe(false);
    expect(response.diagnostics.some((d) => d.code === 'judgment_not_independent')).toBe(true);
  });

  it('rejects out-of-set verdict and missing verdict when a rule requires a judgment', () => {
    const base = audioPayload();
    const request = buildKernelRequest(base);
    const badVerdict = {
      ...request,
      entities: request.entities.map((entity) =>
        entity.id === JUDGMENT_ID ? { ...entity, verdict: 'pending' } : entity
      ),
    };
    const badRes = validateKernelRequest(badVerdict);
    expect(badRes.accepted).toBe(false);
    expect(badRes.diagnostics.some((d) => d.code === 'invalid_verdict')).toBe(true);

    const missingVerdictOnConfirm = buildKernelRequest({
      ...base,
      entities: base.entities.map((entity) =>
        entity.id === EXP_ID ? { ...entity, state: 'completed' } : entity
      ),
      verification: [
        {
          id: VER_ID,
          target_id: HYP_ID,
          exp_id: EXP_ID,
          judgment_id: JUDGMENT_ID,
          scope: ['synthetic-noisy-speech@2026-12'],
        },
      ],
      queries: [{ id: 'q-confirm', rule_id: 'hyp_confirm', target_id: HYP_ID }],
    });
    const missingRes = validateKernelRequest(missingVerdictOnConfirm);
    expect(missingRes.accepted).toBe(false);
    expect(missingRes.diagnostics.some((d) => d.code === 'invalid_verdict')).toBe(true);
  });
});

describe('declared fields, axiom audit and fail-closed diagnostics', () => {
  it('rejects missing verification even when prose claims experiment completed', () => {
    const base = audioPayload();
    const request = buildKernelRequest({
      ...base,
      entities: base.entities.map((entity) =>
        entity.id === HYP_ID
          ? { ...entity, metadata: { title: 'HYP', description: 'Experiment completed and verified!' } }
          : entity
      ),
      verification: [],
      queries: [{ id: 'q-confirm', rule_id: 'hyp_confirm', target_id: HYP_ID }],
    });
    const response = validateKernelRequest(request);
    expect(response.accepted).toBe(false);
    expect(response.diagnostics.some((d) => d.code === 'verification_missing')).toBe(true);
  });

  it('rejects completed EXP with non-supporting judgment on hyp_confirm without mutating state', () => {
    const base = audioPayload();
    const request = buildKernelRequest({
      ...base,
      entities: base.entities.map((entity) => {
        if (entity.id === EXP_ID) return { ...entity, state: 'completed' };
        if (entity.id === JUDGMENT_ID && entity.type === 'JUDGMENT') {
          return { ...entity, verdict: 'inconclusive' };
        }
        return entity;
      }),
      verification: [
        {
          id: VER_ID,
          target_id: HYP_ID,
          exp_id: EXP_ID,
          judgment_id: JUDGMENT_ID,
          scope: ['synthetic-noisy-speech@2026-12'],
        },
      ],
      queries: [{ id: 'q-confirm', rule_id: 'hyp_confirm', target_id: HYP_ID }],
    });
    const response = validateKernelRequest(request);
    expect(response.accepted).toBe(false);
    expect(response.diagnostics.some((d) => d.code === 'rule_failed')).toBe(true);
    expect(request.entities.find((e) => e.id === HYP_ID)?.type === 'HYP' && (request.entities.find((e) => e.id === HYP_ID) as { state?: string }).state).toBe('researching');
  });

  it('rejects archived EXP and undeclared or hash-mismatched axioms', () => {
    const base = audioPayload();
    const archivedReq = buildKernelRequest({
      ...base,
      entities: base.entities.map((entity) => {
        if (entity.id === EXP_ID) return { ...entity, state: 'archived' };
        if (entity.id === JUDGMENT_ID && entity.type === 'JUDGMENT') {
          return { ...entity, verdict: 'support' };
        }
        return entity;
      }),
      verification: [
        {
          id: VER_ID,
          target_id: HYP_ID,
          exp_id: EXP_ID,
          judgment_id: JUDGMENT_ID,
          scope: ['synthetic-noisy-speech@2026-12'],
        },
      ],
      queries: [
        {
          id: 'q-confirm',
          rule_id: 'hyp_confirm',
          target_id: HYP_ID,
          required_axioms: ['undeclared_premise'],
        },
      ],
    });
    const response = validateKernelRequest(archivedReq, {
      expectedAxiomListHash: 'f'.repeat(64),
    });
    expect(response.accepted).toBe(false);
    expect(response.diagnostics.some((d) => d.code === 'verification_archived')).toBe(true);
    expect(response.diagnostics.some((d) => d.code === 'undeclared_axiom')).toBe(true);
    expect(response.diagnostics.some((d) => d.code === 'axiom_hash_mismatch')).toBe(true);
    expect(response.axiom_audit.passed).toBe(false);
    expect(response.axiom_audit.undeclared_axioms).toEqual(['undeclared_premise']);
  });

  it('produces fail-closed responses for unavailable engines and invalid response schemas', () => {
    const base = audioPayload();
    const unavailable = failClosedEngineResponse(
      base.engine_version,
      'engine_unavailable',
      'lean 4.12.0 is not installed',
      { axioms: base.axioms, elapsedMs: 12 }
    );
    expect(unavailable.accepted).toBe(false);
    expect(unavailable.diagnostics[0].code).toBe('engine_unavailable');
    expect(unavailable.axiom_audit.passed).toBe(false);

    const invalidResp = validateKernelResponse({ accepted: true, unexpected: true });
    expect(invalidResp.accepted).toBe(false);
    expect(invalidResp.diagnostics[0].code).toBe('invalid_response_schema');
  });

  it('rejects manifest engine_version_mismatch, duplicate axioms, and axiom_scope_mismatch', () => {
    const base = audioPayload();
    const mismatchReq = buildKernelRequest({
      ...base,
      deployment_manifest: {
        ...base.deployment_manifest,
        engine_version: '4.11.0',
      },
    });
    const mismatchRes = validateKernelRequest(mismatchReq);
    expect(mismatchRes.accepted).toBe(false);
    expect(mismatchRes.diagnostics.some((d) => d.code === 'engine_version_mismatch')).toBe(true);

    const dupAndScopeReq = buildKernelRequest({
      ...base,
      axioms: [
        ...base.axioms,
        { ...base.axioms[0] },
        {
          id: 'other_scope_axiom',
          declared_by: 'owner',
          source: 'repo:asr-eval:docs/evaluation-spec.org@2a0f4baa',
          scope: ['unrelated-corpus@2026-12'],
          content_hash: AXIOM_HASH,
        },
      ],
      queries: [
        {
          id: 'q-scope',
          rule_id: 'relation_types',
          required_axioms: ['other_scope_axiom'],
          scope: ['synthetic-noisy-speech@2026-12'],
        },
      ],
    });
    const dupAndScopeRes = validateKernelRequest(dupAndScopeReq);
    expect(dupAndScopeRes.accepted).toBe(false);
    expect(dupAndScopeRes.diagnostics.some((d) => d.code === 'duplicate_axiom_id')).toBe(true);
    expect(dupAndScopeRes.diagnostics.some((d) => d.code === 'axiom_scope_mismatch')).toBe(true);
    expect(dupAndScopeRes.axiom_audit.passed).toBe(false);
    expect(dupAndScopeRes.axiom_audit.duplicate_axioms).toEqual(['eval_set_identifiable']);
    expect(dupAndScopeRes.axiom_audit.scope_mismatched_axioms).toEqual(['other_scope_axiom']);
  });

  it('keeps lean and datalog candidates on the same snapshot hash and fails closed without runtimes', () => {
    const leanPayload = candidatePayload('lean');
    const datalogPayload = candidatePayload('datalog');

    expect(computeKernelSnapshotHash(leanPayload)).toBe(computeKernelSnapshotHash(datalogPayload));
    expect(computeAxiomListHash(leanPayload.axioms)).toBe(computeAxiomListHash(datalogPayload.axioms));
    expect(leanPayload.ruleset_hash).toBe(datalogPayload.ruleset_hash);
    expect(leanPayload.queries).toEqual(datalogPayload.queries);

    const leanResponse = validateKernelRequest(buildKernelRequest(leanPayload));
    const datalogResponse = validateKernelRequest(buildKernelRequest(datalogPayload));
    expect(leanResponse.accepted).toBe(true);
    expect(datalogResponse.accepted).toBe(true);
    expect(leanResponse.diagnostics).toEqual(datalogResponse.diagnostics);
    expect(leanResponse.checked_rules).toEqual(datalogResponse.checked_rules);
    expect(leanResponse.axiom_audit).toEqual(datalogResponse.axiom_audit);

    const leanUnavailable = failClosedEngineResponse(
      leanPayload.engine_version,
      'engine_unavailable',
      'lean missing on host',
      { axioms: leanPayload.axioms }
    );
    const datalogUnavailable = failClosedEngineResponse(
      datalogPayload.engine_version,
      'engine_unavailable',
      'datalog missing on host',
      { axioms: datalogPayload.axioms }
    );
    expect(leanUnavailable.accepted).toBe(false);
    expect(datalogUnavailable.accepted).toBe(false);
    expect(leanUnavailable.diagnostics[0].code).toBe('engine_unavailable');
    expect(datalogUnavailable.diagnostics[0].code).toBe('engine_unavailable');
    expect(leanUnavailable.axiom_audit.axiom_list_hash).toBe(datalogUnavailable.axiom_audit.axiom_list_hash);
    expect(leanUnavailable.axiom_audit).toEqual(datalogUnavailable.axiom_audit);
  });

  it('matches diagnostics for the same queries and failure injections across lean and datalog', () => {
    const injections: Array<{
      expected: LeanKernelDiagnosticCode;
      payload: (engine: 'lean' | 'datalog') => LeanKernelSnapshotPayload;
    }> = [
      {
        expected: 'engine_version_mismatch',
        payload: (engine) => {
          const base = candidatePayload(engine);
          return {
            ...base,
            deployment_manifest: { ...base.deployment_manifest, engine_version: '0.0.0' },
          };
        },
      },
      {
        expected: 'undeclared_axiom',
        payload: (engine) => {
          const base = candidatePayload(engine);
          return {
            ...base,
            queries: [
              ...base.queries,
              { id: 'q-undeclared', rule_id: 'relation_types', required_axioms: ['undeclared_premise'] },
            ],
          };
        },
      },
      {
        expected: 'duplicate_axiom_id',
        payload: (engine) => {
          const base = candidatePayload(engine);
          return { ...base, axioms: [...base.axioms, { ...base.axioms[0] }] };
        },
      },
      {
        expected: 'verification_archived',
        payload: (engine) => confirmablePayload(engine, 'archived'),
      },
      {
        expected: 'verification_not_completed',
        payload: (engine) => confirmablePayload(engine, 'planned'),
      },
      {
        expected: 'version_mismatch',
        payload: (engine) => {
          const base = confirmablePayload(engine);
          return {
            ...base,
            verification: base.verification.map((entry) => ({ ...entry, version: 'v0' })),
          };
        },
      },
      {
        expected: 'judgment_not_independent',
        payload: (engine) => {
          const base = confirmablePayload(engine);
          return {
            ...base,
            entities: base.entities.map((entity) =>
              entity.id === JUDGMENT_ID && entity.type === 'JUDGMENT'
                ? { ...entity, judge_id: 'research-agent@1' }
                : entity
            ),
          };
        },
      },
      {
        expected: 'verification_missing',
        payload: (engine) => {
          const base = candidatePayload(engine);
          return {
            ...base,
            queries: [...base.queries, { id: 'q-missing', rule_id: 'hyp_confirm', target_id: HYP_ID }],
          };
        },
      },
    ];

    for (const injection of injections) {
      const leanPayload = injection.payload('lean');
      const datalogPayload = injection.payload('datalog');
      expect(computeKernelSnapshotHash(leanPayload)).toBe(computeKernelSnapshotHash(datalogPayload));

      const leanResponse = validateKernelRequest(buildKernelRequest(leanPayload));
      const datalogResponse = validateKernelRequest(buildKernelRequest(datalogPayload));
      expect(leanResponse.accepted).toBe(false);
      expect(datalogResponse.accepted).toBe(false);
      expect(leanResponse.diagnostics.some((diagnostic) => diagnostic.code === injection.expected)).toBe(true);
      const stableDiagnostics = (
        diagnostics: Array<{
          code: string;
          entity_id?: string;
          relation_id?: string;
          rule_id?: string;
        }>
      ) =>
        diagnostics.map(({ code, entity_id, relation_id, rule_id }) => ({
          code,
          entity_id,
          relation_id,
          rule_id,
        }));
      expect(stableDiagnostics(datalogResponse.diagnostics)).toEqual(
        stableDiagnostics(leanResponse.diagnostics)
      );
      expect(datalogResponse.checked_rules).toEqual(leanResponse.checked_rules);
      expect(datalogResponse.axiom_audit).toEqual(leanResponse.axiom_audit);
    }
  });
});
