import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildBuiltInKernelRequest,
  evaluateKernelRequest,
  formatOptionalEngineInstallInstructions,
  type BuiltInSnapshotInput,
} from '../../../src/core/research/builtin-rule-engine.js';
import {
  BUILTIN_KERNEL_ENGINE_VERSION,
  DEFAULT_KERNEL_ENGINE,
  LEAN_KERNEL_CONTRACT_VERSION,
  PINNED_LEAN_TOOLCHAIN,
  PINNED_LEAN_VERSION,
  buildKernelRequest,
  computeAxiomListHash,
} from '../../../src/core/research/lean-kernel-contract.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const QUESTION_ID = '74a84219-8c95-4660-a0b7-875ef557b4ba';
const HYP_ID = '79e74372-2cc4-4b41-a0b4-ba5ce3ec6c94';
const EXP_ID = '902f945b-5180-4cf6-a52f-970c763f6f42';
const JUDGMENT_ID = '7e96e39f-54f2-48b8-97ad-2b8d1d8f8a7d';
const EVENT_ID = 'a1111111-1111-4111-8111-111111111111';
const REL_ID = 'b1111111-1111-4111-8111-111111111111';
const VER_ID = 'c1111111-1111-4111-8111-111111111111';
const RULESET_HASH = 'a'.repeat(64);
const ARTIFACT_HASH = 'b'.repeat(64);
const AXIOM_HASH = 'c'.repeat(64);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function baseSnapshot(overrides: Partial<BuiltInSnapshotInput> = {}): BuiltInSnapshotInput {
  return {
    ruleset_hash: RULESET_HASH,
    entities: [
      {
        id: QUESTION_ID,
        type: 'QUESTION',
        domain_id: DOMAIN_ID,
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
      },
      {
        id: HYP_ID,
        type: 'HYP',
        state: 'researching',
        author_id: 'research-agent@1',
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
      },
      {
        id: EXP_ID,
        type: 'EXP',
        state: 'completed',
        author_id: 'research-agent@1',
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
      },
      {
        id: JUDGMENT_ID,
        type: 'JUDGMENT',
        judge_kind: 'program',
        judge_id: 'independent-verifier@1',
        target: HYP_ID,
        verdict: 'support',
        evidence: [EXP_ID],
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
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
        id: 'q-confirm',
        rule_id: 'hyp_confirm',
        target_id: HYP_ID,
        required_axioms: ['eval_set_identifiable'],
        scope: ['synthetic-noisy-speech@2026-12'],
        version: 'v1',
      },
    ],
    options: {
      timeout_ms: 5000,
      fail_closed: true,
    },
    ...overrides,
  };
}

describe('built-in TS deterministic rule engine', () => {
  it('accepts a valid confirmation snapshot with zero external runtime dependencies', () => {
    const request = buildBuiltInKernelRequest(baseSnapshot());
    expect(request.engine).toBe(DEFAULT_KERNEL_ENGINE);
    expect(request.engine_version).toBe(BUILTIN_KERNEL_ENGINE_VERSION);

    const response = evaluateKernelRequest(request, {
      expectedAxiomListHash: computeAxiomListHash(request.axioms),
    });
    expect(response.accepted).toBe(true);
    expect(response.diagnostics).toEqual([]);
    expect(response.engine_version).toBe(BUILTIN_KERNEL_ENGINE_VERSION);
    expect(response.axiom_audit.passed).toBe(true);
    expect(response.checked_rules).toContain('hyp_confirm');
    expect(response.checked_rules).toContain('axiom_audit');
  });

  it('rejects undeclared axioms, duplicate axioms, and built-in engine version mismatches', () => {
    const base = baseSnapshot();
    const axiomReq = buildBuiltInKernelRequest({
      ...base,
      axioms: [...base.axioms, { ...base.axioms[0] }],
      queries: [
        {
          ...base.queries[0],
          required_axioms: ['eval_set_identifiable', 'missing_axiom'],
        },
      ],
    });
    const axiomRes = evaluateKernelRequest(axiomReq);
    expect(axiomRes.accepted).toBe(false);
    expect(axiomRes.diagnostics.some((d) => d.code === 'duplicate_axiom_id')).toBe(true);
    expect(axiomRes.diagnostics.some((d) => d.code === 'undeclared_axiom')).toBe(true);
    expect(axiomRes.axiom_audit.passed).toBe(false);

    const wrongVersionReq = buildKernelRequest({
      ...base,
      contract_version: LEAN_KERNEL_CONTRACT_VERSION,
      engine: DEFAULT_KERNEL_ENGINE,
      engine_version: 'builtin-ts-v0',
      deployment_manifest: {
        manifest_id: 'builtin-ts-v0',
        engine: DEFAULT_KERNEL_ENGINE,
        engine_version: 'builtin-ts-v0',
        ruleset_hash: RULESET_HASH,
        artifact_hash: ARTIFACT_HASH,
      },
    });
    const versionRes = evaluateKernelRequest(wrongVersionReq);
    expect(versionRes.accepted).toBe(false);
    expect(versionRes.diagnostics[0].code).toBe('engine_version_mismatch');
  });

  it('rejects version mismatches, missing/uncompleted/archived verification, and non-independent judgments', () => {
    const base = baseSnapshot();

    const versionMismatch = evaluateKernelRequest(
      buildBuiltInKernelRequest({
        ...base,
        verification: base.verification.map((entry) => ({ ...entry, version: 'v0' })),
      })
    );
    expect(versionMismatch.accepted).toBe(false);
    expect(versionMismatch.diagnostics.some((d) => d.code === 'version_mismatch')).toBe(true);

    const missingVerification = evaluateKernelRequest(
      buildBuiltInKernelRequest({
        ...base,
        verification: [],
      })
    );
    expect(missingVerification.accepted).toBe(false);
    expect(missingVerification.diagnostics.some((d) => d.code === 'verification_missing')).toBe(true);

    const plannedExp = evaluateKernelRequest(
      buildBuiltInKernelRequest({
        ...base,
        entities: base.entities.map((entity) =>
          entity.id === EXP_ID ? { ...entity, state: 'planned' } : entity
        ),
      })
    );
    expect(plannedExp.accepted).toBe(false);
    expect(plannedExp.diagnostics.some((d) => d.code === 'verification_not_completed')).toBe(true);

    const archivedExp = evaluateKernelRequest(
      buildBuiltInKernelRequest({
        ...base,
        entities: base.entities.map((entity) =>
          entity.id === EXP_ID ? { ...entity, state: 'archived' } : entity
        ),
      })
    );
    expect(archivedExp.accepted).toBe(false);
    expect(archivedExp.diagnostics.some((d) => d.code === 'verification_archived')).toBe(true);

    const selfJudgment = evaluateKernelRequest(
      buildBuiltInKernelRequest({
        ...base,
        entities: base.entities.map((entity) =>
          entity.id === JUDGMENT_ID && entity.type === 'JUDGMENT'
            ? { ...entity, judge_id: 'research-agent@1' }
            : entity
        ),
      })
    );
    expect(selfJudgment.accepted).toBe(false);
    expect(selfJudgment.diagnostics.some((d) => d.code === 'judgment_not_independent')).toBe(true);
  });

  it('fails closed with explicit cross-platform install instructions when optional Lean is requested but absent', () => {
    const emptyDir = makeTempDir('tspec-no-lean-');
    const base = baseSnapshot();
    const leanReq = buildKernelRequest({
      ...base,
      contract_version: LEAN_KERNEL_CONTRACT_VERSION,
      engine: 'lean',
      engine_version: PINNED_LEAN_VERSION,
      deployment_manifest: {
        manifest_id: 'lean-4.12-pinned',
        engine: 'lean',
        engine_version: PINNED_LEAN_VERSION,
        ruleset_hash: RULESET_HASH,
        artifact_hash: ARTIFACT_HASH,
      },
    });

    const posixRes = evaluateKernelRequest(leanReq, {
      platform: 'darwin',
      env: { PATH: emptyDir, HOME: emptyDir },
    });
    expect(posixRes.accepted).toBe(false);
    expect(posixRes.diagnostics[0].code).toBe('engine_unavailable');
    expect(posixRes.diagnostics[0].message).toContain(PINNED_LEAN_TOOLCHAIN);
    expect(posixRes.diagnostics[0].message).toContain('elan-init.sh');

    const winRes = evaluateKernelRequest(leanReq, {
      platform: 'win32',
      env: { PATH: emptyDir, USERPROFILE: 'C:\\Users\\example' },
    });
    expect(winRes.accepted).toBe(false);
    expect(winRes.diagnostics[0].code).toBe('engine_unavailable');
    expect(winRes.diagnostics[0].message).toContain('%USERPROFILE%\\.elan\\bin');
    expect(winRes.diagnostics[0].message).toContain(PINNED_LEAN_TOOLCHAIN);
  });

  it('fails closed with engine_version_mismatch when optional Lean binary reports a different version', () => {
    if (process.platform === 'win32') return;
    const binDir = makeTempDir('tspec-fake-lean-');
    const leanPath = path.join(binDir, 'lean');
    const lakePath = path.join(binDir, 'lake');
    writeFileSync(leanPath, '#!/bin/sh\necho "Lean (version 4.11.0, arm64-apple-darwin)"\n');
    writeFileSync(lakePath, '#!/bin/sh\necho "Lake version 5.0.0"\n');
    chmodSync(leanPath, 0o755);
    chmodSync(lakePath, 0o755);

    const base = baseSnapshot();
    const leanReq = buildKernelRequest({
      ...base,
      contract_version: LEAN_KERNEL_CONTRACT_VERSION,
      engine: 'lean',
      engine_version: PINNED_LEAN_VERSION,
      deployment_manifest: {
        manifest_id: 'lean-4.12-pinned',
        engine: 'lean',
        engine_version: PINNED_LEAN_VERSION,
        ruleset_hash: RULESET_HASH,
        artifact_hash: ARTIFACT_HASH,
      },
    });
    const res = evaluateKernelRequest(leanReq, {
      platform: process.platform,
      env: { PATH: binDir, HOME: binDir },
    });
    expect(res.accepted).toBe(false);
    expect(res.diagnostics[0].code).toBe('engine_version_mismatch');
    expect(res.diagnostics[0].message).toContain('4.11.0');
    expect(res.diagnostics[0].message).toContain(PINNED_LEAN_VERSION);
    expect(res.diagnostics[0].message).toContain(formatOptionalEngineInstallInstructions('lean', process.platform));
  });

  it('fails closed with honest undecided Datalog guidance when optional Datalog is requested but absent', () => {
    const emptyDir = makeTempDir('tspec-no-datalog-');
    const base = baseSnapshot();
    const datalogReq = buildKernelRequest({
      ...base,
      contract_version: LEAN_KERNEL_CONTRACT_VERSION,
      engine: 'datalog',
      engine_version: 'souffle-2.4',
      deployment_manifest: {
        manifest_id: 'datalog-souffle-2.4-pinned',
        engine: 'datalog',
        engine_version: 'souffle-2.4',
        ruleset_hash: RULESET_HASH,
        artifact_hash: ARTIFACT_HASH,
      },
    });
    const res = evaluateKernelRequest(datalogReq, {
      platform: 'darwin',
      env: { PATH: emptyDir, HOME: emptyDir },
    });
    expect(res.accepted).toBe(false);
    expect(res.diagnostics[0].code).toBe('engine_unavailable');
    expect(res.diagnostics[0].message).toContain('souffle');
    expect(res.diagnostics[0].message).toContain('undecided');
  });
});
