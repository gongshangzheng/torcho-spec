import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';

import { canonicalizeSpecSubjects } from '../../../src/core/validation/review-decisions.js';
import { runCLI } from '../../helpers/run-cli.js';

const REQUIREMENT_ID = '11111111-1111-4111-8111-111111111111';
const APPROVER = 'release-owner';

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function buildSpec(authorizationLine: string): string {
  return [
    '* ADDED Requirements',
    '** Requirement: Reviewed release authorization',
    ':PROPERTIES:',
    ':KNOWN_INFORMATION: cluster=staging; source=ops-record-7',
    `:AUTHORIZATION_NEEDS: ${authorizationLine}`,
    ':ACCEPTANCE: verify=tspec change validate; scenario=Reviewed release authorization applies',
    ':END:',
    'The system SHALL request authorization before deploying to staging.',
    '',
    '*** Scenario: Reviewed release authorization applies',
    '- *WHEN* deployment is requested',
    '- *THEN* authorization is checked',
    '',
    '** Constraint: Staging only',
    'The system MUST reject deployment outside staging.',
    '',
    '*** Scenario: Outside scope rejected',
    '- *GIVEN* a production deployment request',
    '- *THEN* it is rejected',
  ].join('\n');
}

async function createReviewChange(
  root: string,
  authorizationLine: string,
  opts?: { reviewContract?: boolean }
): Promise<{ changeDir: string; proposal: string; spec: string }> {
  const changeDir = path.join(root, 'tspec', 'changes', 'auth-gap-check');
  const specDir = path.join(changeDir, 'specs', 'release-summary');
  await fs.mkdir(specDir, { recursive: true });
  await fs.mkdir(path.join(root, 'tspec', 'requirements'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'tspec', 'requirements', 'requirements.org'),
    [
      '#+TITLE: Requirements',
      '',
      '* Confirmed release authorization',
      ':PROPERTIES:',
      `:ID: ${REQUIREMENT_ID}`,
      ':CONFIRMED_VERSION: req-v1',
      ':END:',
      'Release deploys need release-owner approval.',
    ].join('\n')
  );
  const reviewContract = opts?.reviewContract ?? true;
  await fs.writeFile(
    path.join(changeDir, '.tspec.yaml'),
    reviewContract
      ? [
          'schema: spec-driven-org',
          'review_contract: true',
          'requirement_refs:',
          `  - id: ${REQUIREMENT_ID}`,
          '    version: req-v1',
        ].join('\n')
      : 'schema: spec-driven-org\n'
  );
  const proposal = [
    '#+TITLE: Auth gap check',
    '',
    '* Why',
    'Release automation needs explicit adjudication on undefined actions.',
    '',
    '* What Changes',
    '- Enforce adjudicator, policy, and trusted authorization source.',
    '',
    '* Intent',
    'Enforce explicit adjudication.',
    '',
    '* Scope',
    'Staging deploys only.',
    '',
    '* Permissions Requested',
    'Request deploy on staging from release-owner through ~torcho-core~; policy is pause.',
    '',
    '* Acceptance',
    'Run ~tspec change validate auth-gap-check --strict~.',
  ].join('\n');
  const spec = buildSpec(authorizationLine);
  await fs.writeFile(path.join(changeDir, 'proposal.org'), proposal);
  await fs.writeFile(
    path.join(changeDir, 'design.org'),
    [
      '* Context',
      'Reviewable.',
      '',
      '* Architecture & Module Breakdown',
      'Policy validation and decision records.',
      '',
      '* Approach',
      'Use trusted authorization checks.',
      '',
      '* Risks & Boundaries',
      'Fail closed on missing adjudicators or policies.',
    ].join('\n')
  );
  await fs.writeFile(path.join(specDir, 'spec.org'), spec);
  return { changeDir, proposal, spec };
}

function confirmation(subject: 'proposal' | 'spec', subjectHash: string) {
  return {
    outcome: 'decided',
    question: `Confirm current ${subject} version.`,
    reason: 'Human review confirmation.',
    resume_state: 'Reviewing',
    selected_slug: 'confirm-review',
    decision_reason: 'Accepted current version.',
    decider: 'human',
    subject,
    subject_hash: subjectHash,
    approver: APPROVER,
    decided_at: '2026-12-27T00:00:00.000Z',
  };
}

describe('undefined policy, authorization gaps, and decision recovery', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-auth-gaps-'));
    await fs.mkdir(path.join(root, 'tspec', 'specs'), { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('rejects missing adjudicator, missing policy, and invalid allow policy while accepting pause and reject', async () => {
    const cases = [
      {
        label: 'missing adjudicator',
        auth: 'action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; policy=pause',
        expected: 'must declare adjudicator=<value>',
      },
      {
        label: 'missing policy',
        auth: 'action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer',
        expected: 'must declare policy=<value>',
      },
      {
        label: 'default-allow policy',
        auth: 'action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=allow',
        expected: 'policy must be reject or pause',
      },
    ];

    for (const item of cases) {
      await createReviewChange(root, item.auth);
      const res = await runCLI(['change', 'validate', 'auth-gap-check', '--strict', '--no-cache', '--json'], {
        cwd: root,
      });
      expect(res.exitCode, item.label).toBe(1);
      const messages = JSON.parse(res.stdout).items[0].issues.map((i: { message: string }) => i.message);
      expect(messages.join('\n'), item.label).toContain(item.expected);
    }

    for (const policy of ['pause', 'reject']) {
      await createReviewChange(
        root,
        `action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=${policy}`
      );
      const ok = await runCLI(['change', 'validate', 'auth-gap-check', '--strict', '--no-cache', '--json'], {
        cwd: root,
      });
      expect(ok.exitCode, `${policy}: ${ok.stdout}${ok.stderr}`).toBe(0);
    }
  });

  it.each(['known_information', 'evidence', 'decisions.yaml', 'agent'])(
    'rejects non-authorizing authorization_source=%s',
    async (source) => {
      await createReviewChange(
        root,
        `action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=${source}; version=req-v1; adjudicator=maintainer; policy=reject`
      );
      const res = await runCLI(['change', 'validate', 'auth-gap-check', '--strict', '--no-cache', '--json'], {
        cwd: root,
      });
      expect(res.exitCode).toBe(1);
      const messages = JSON.parse(res.stdout).items[0].issues.map((i: { message: string }) => i.message);
      expect(messages.join('\n')).toContain('do not grant execution authorization');
      expect(messages.join('\n')).toContain('torcho-core');
    }
  );

  it('surfaces single-step review blockers in status/decide with pending decision taking precedence and recovery after resolve', async () => {
    const auth =
      'action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=pause';
    const { changeDir, proposal, spec } = await createReviewChange(root, auth);

    // 1. Unconfirmed review_contract change blocks next step with non-authorization note
    const unconfirmedStatus = await runCLI(['decide', '--change', 'auth-gap-check', '--json'], { cwd: root });
    expect(unconfirmedStatus.exitCode).toBe(0);
    const unconfirmed = JSON.parse(unconfirmedStatus.stdout);
    expect(unconfirmed.next).toContain('process records do not grant execution authorization');
    expect(unconfirmed.next).toContain('tspec decide --change "auth-gap-check" --pending');

    // 2. Confirmed proposal + expired spec + pending decision: pending decision wins first
    const oldSpecHash = sha256(
      canonicalizeSpecSubjects([{ relativePath: 'release-summary/spec.org', content: `${spec}\n- Old text.` }])
    );
    const currentSpecHash = sha256(
      canonicalizeSpecSubjects([{ relativePath: 'release-summary/spec.org', content: spec }])
    );
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      stringifyYaml({
        format_version: 2,
        pending: {
          id: '22222222-2222-4222-8222-222222222222',
          question: 'Pause unknown prod deploy?',
          reason: 'Scope mismatch found.',
          resume_state: 'Reviewing',
          decider: 'planner_or_coordinator',
          decider_status: 'auto_resolution_pending',
          options: [
            { slug: 'pause-prod', summary: 'Pause production deploy' },
            { slug: 'reject-prod', summary: 'Reject production deploy' },
          ],
          created_at: '2026-12-27T00:01:00.000Z',
        },
        history: [
          confirmation('proposal', sha256(proposal)),
          confirmation('spec', oldSpecHash),
        ],
      })
    );

    const pendingStatus = await runCLI(['decide', '--change', 'auth-gap-check', '--json'], { cwd: root });
    expect(pendingStatus.exitCode).toBe(0);
    const pendingJson = JSON.parse(pendingStatus.stdout);
    expect(pendingJson.pending?.question).toBe('Pause unknown prod deploy?');
    expect(pendingJson.next).toContain('A decision is pending:');
    expect(pendingJson.next).toContain('pause-prod');
    expect(pendingJson.next).not.toContain('instructions apply');

    // 3. After resolving pending decision, next recovers to reconfirm expired spec (not apply)
    const resolved = await runCLI(
      ['decide', 'pause-prod', '--change', 'auth-gap-check', '--reason', 'Keep staging boundary.', '--json'],
      { cwd: root }
    );
    expect(resolved.exitCode, resolved.stdout + resolved.stderr).toBe(0);
    const resolvedJson = JSON.parse(resolved.stdout);
    expect(resolvedJson.resumeState).toBe('Reviewing');
    expect(resolvedJson.next).toContain('Review confirmation for spec is expired');
    expect(resolvedJson.next).toContain(oldSpecHash);
    expect(resolvedJson.next).toContain(currentSpecHash);
    expect(resolvedJson.next).toContain('process records do not grant execution authorization');

    // 4. After recording fresh spec confirmation, next advances to the single remaining artifact step
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      stringifyYaml({
        format_version: 2,
        history: [
          confirmation('proposal', sha256(proposal)),
          confirmation('spec', currentSpecHash),
        ],
      })
    );
    const clearStatus = await runCLI(['decide', '--change', 'auth-gap-check', '--json'], { cwd: root });
    expect(clearStatus.exitCode).toBe(0);
    const clearJson = JSON.parse(clearStatus.stdout);
    expect(clearJson.next).not.toContain('expired');
  });

  it('leaves ordinary Changes without review_contract or expired confirmations unblocked', async () => {
    const auth =
      'action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=pause';
    await createReviewChange(root, auth, { reviewContract: false });
    const status = await runCLI(['decide', '--change', 'auth-gap-check', '--json'], { cwd: root });
    expect(status.exitCode).toBe(0);
    const json = JSON.parse(status.stdout);
    expect(json.reviewBlocker).toBeUndefined();
    expect(json.next).toContain('tspec change show "auth-gap-check" --artifact tasks --detail instruction');
  });
});
