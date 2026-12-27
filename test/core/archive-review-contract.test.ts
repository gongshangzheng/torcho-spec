import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';

import { computeCriteriaSha256 } from '../../src/core/org-task-evidence.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { canonicalizeSpecSubjects } from '../../src/core/validation/review-decisions.js';
import { runCLI } from '../helpers/run-cli.js';

const REQUIREMENT_ID = '11111111-1111-4111-8111-111111111111';
const APPROVER = 'release-owner';

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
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

function buildTasksOrg(): string {
  const base = [
    '#+TITLE: Tasks',
    '#+TSPEC_TASK_MODEL: workflow-v1',
    '#+TODO: TODO DOING VERIFY WAITING | DONE CANCELLED ABORTED',
    '',
    '* DONE Verify archive confirmation',
    ':PROPERTIES:',
    ':ID: 33333333-3333-4333-8333-333333333333',
    ':HANDLE: verify-archive-confirmation',
    ':DRIVER: orca',
    ':END:',
    '** Criteria',
    '*** Archive check',
    ':PROPERTIES:',
    ':ID: 44444444-4444-4444-8444-444444444444',
    ':SLUG: archive-check',
    ':VERIFIER: intelligence',
    ':END:',
    'Verify the review archive check passes.',
    '',
  ].join('\n');
  const parsed = parseOrgTasksDocument(base, 'tasks.org');
  const sha = computeCriteriaSha256(parsed.tasks[0].task.criteria);
  return [
    base.trimEnd(),
    '** Evidences',
    '*** [PASS] 2026-12-27T00:00:00.000Z Accepted by independent-verifier',
    ':PROPERTIES:',
    ':ID: 55555555-5555-4555-8555-555555555555',
    ':SLUG: record-1',
    ':RESULT: pass',
    `:CRITERIA_SHA256: ${sha}`,
    ':RECORDED_AT: 2026-12-27T00:00:00.000Z',
    ':RECORDER: independent-verifier',
    ':END:',
    'Accepted.',
    '',
  ].join('\n');
}

async function createArchivableChange(
  root: string,
  changeName: string,
  opts?: { reviewContract?: boolean }
): Promise<{ changeDir: string; proposal: string; spec: string; specHash: string }> {
  const changeDir = path.join(root, 'tspec', 'changes', changeName);
  const specDir = path.join(changeDir, 'specs', 'archive-review');
  await fs.mkdir(specDir, { recursive: true });
  await fs.mkdir(path.join(root, 'tspec', 'requirements'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'tspec', 'requirements', 'requirements.org'),
    [
      '#+TITLE: Requirements',
      '',
      '* Confirmed archive review',
      ':PROPERTIES:',
      `:ID: ${REQUIREMENT_ID}`,
      ':CONFIRMED_VERSION: req-v1',
      ':END:',
      'Archive must verify review confirmation version bindings.',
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
    '#+TITLE: Archive review check',
    '',
    '* Why',
    'Confirm archive blocks unconfirmed or expired review records.',
    '',
    '* What Changes',
    '- Block archive on unconfirmed/expired review confirmations or pending decisions.',
    '',
    '* Intent',
    'Preserve version-bound confirmation history during archive.',
    '',
    '* Scope',
    'Archive pre-flight validation only.',
    '',
    '* Permissions Requested',
    'Request deploy on staging from release-owner through ~torcho-core~; policy is pause.',
    '',
    '* Acceptance',
    `Run ~tspec change validate ${changeName} --strict~.`,
  ].join('\n');
  const spec = [
    '* ADDED Requirements',
    '** Requirement: Archive confirmation check',
    ':PROPERTIES:',
    ':KNOWN_INFORMATION: cluster=staging; source=ops-record-7',
    ':AUTHORIZATION_NEEDS: action=deploy; resource=cluster; scope=staging; approver=release-owner; authorization_source=torcho-core; version=req-v1; adjudicator=maintainer; policy=pause',
    ':ACCEPTANCE: verify=tspec archive; scenario=Archive checks version binding',
    ':END:',
    'The system SHALL verify confirmation hashes before archiving.',
    '',
    '*** Scenario: Archive checks version binding',
    '- *WHEN* archive runs',
    '- *THEN* mismatched or unconfirmed versions block archive without creating acceptance files',
    '',
    '** Constraint: No acceptance file',
    'The system MUST NOT create an acceptance file during archive.',
    '',
    '*** Scenario: History retained cleanly',
    '- *WHEN* archive succeeds',
    '- *THEN* decisions.yaml stays intact in the archive directory',
  ].join('\n');
  await fs.writeFile(path.join(changeDir, 'proposal.org'), proposal);
  await fs.writeFile(
    path.join(changeDir, 'design.org'),
    ['* Context', 'Archive check.', '', '* Approach', 'Reuse readReviewBlocker and readPendingDecision.'].join('\n')
  );
  await fs.writeFile(path.join(specDir, 'spec.org'), spec);
  await fs.writeFile(path.join(changeDir, 'tasks.org'), buildTasksOrg());
  const specHash = sha256(
    canonicalizeSpecSubjects([{ relativePath: 'archive-review/spec.org', content: spec }])
  );
  return { changeDir, proposal, spec, specHash };
}

describe('archive review confirmation and history retention', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-archive-review-'));
    await fs.mkdir(path.join(root, 'tspec', 'specs'), { recursive: true });
    await fs.writeFile(path.join(root, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('blocks archiving an unconfirmed review_contract change without moving it or adding acceptance files', async () => {
    const { changeDir } = await createArchivableChange(root, 'unconfirmed-change');
    const res = await runCLI(['change', 'archive', 'unconfirmed-change', '--yes', '--json'], { cwd: root });
    expect(res.exitCode).not.toBe(0);
    expect(res.stdout + res.stderr).toContain('Review confirmation is required for proposal');
    expect(res.stdout + res.stderr).toContain('torcho-core');
    await expect(fs.access(changeDir)).resolves.toBeUndefined();
    expect(await fs.readdir(changeDir)).not.toContain('acceptance.yaml');
  });

  it('blocks archiving when proposal or spec confirmation hash is expired', async () => {
    const { changeDir, proposal, specHash } = await createArchivableChange(root, 'expired-change');
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      stringifyYaml({
        format_version: 2,
        history: [
          confirmation('proposal', sha256(`${proposal}\n- Outdated.`)),
          confirmation('spec', specHash),
        ],
      })
    );

    const expiredProposal = await runCLI(['change', 'archive', 'expired-change', '--yes', '--json'], { cwd: root });
    expect(expiredProposal.exitCode).not.toBe(0);
    expect(expiredProposal.stdout + expiredProposal.stderr).toContain('Review confirmation for proposal is expired');
    await expect(fs.access(changeDir)).resolves.toBeUndefined();

    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      stringifyYaml({
        format_version: 2,
        history: [
          confirmation('proposal', sha256(proposal)),
          confirmation('spec', sha256('outdated-spec')),
        ],
      })
    );
    const expiredSpec = await runCLI(['change', 'archive', 'expired-change', '--yes', '--json'], { cwd: root });
    expect(expiredSpec.exitCode).not.toBe(0);
    expect(expiredSpec.stdout + expiredSpec.stderr).toContain('Review confirmation for spec is expired');
    await expect(fs.access(changeDir)).resolves.toBeUndefined();
  });

  it('blocks archiving when decisions.yaml contains a pending decision', async () => {
    const { changeDir, proposal, specHash } = await createArchivableChange(root, 'pending-change');
    await fs.writeFile(
      path.join(changeDir, 'decisions.yaml'),
      stringifyYaml({
        format_version: 2,
        pending: {
          id: '22222222-2222-4222-8222-222222222222',
          question: 'Pause undefined prod action?',
          reason: 'Authorization gap.',
          resume_state: 'Reviewing',
          decider: 'planner_or_coordinator',
          decider_status: 'auto_resolution_pending',
          options: [
            { slug: 'pause-action', summary: 'Pause action' },
            { slug: 'reject-action', summary: 'Reject action' },
          ],
          created_at: '2026-12-27T00:01:00.000Z',
        },
        history: [
          confirmation('proposal', sha256(proposal)),
          confirmation('spec', specHash),
        ],
      })
    );

    const res = await runCLI(['change', 'archive', 'pending-change', '--yes', '--json'], { cwd: root });
    expect(res.exitCode).not.toBe(0);
    expect(res.stdout + res.stderr).toContain('Pending decision blocks archive');
    expect(res.stdout + res.stderr).toContain('Pause undefined prod action?');
    await expect(fs.access(changeDir)).resolves.toBeUndefined();
  });

  it('archives confirmed review_contract changes, retains decisions.yaml byte-for-byte, and adds no acceptance file', async () => {
    const { changeDir, proposal, specHash } = await createArchivableChange(root, 'confirmed-change');
    const decisionsContent = stringifyYaml({
      format_version: 2,
      history: [
        confirmation('proposal', sha256(proposal)),
        confirmation('spec', specHash),
      ],
    });
    await fs.writeFile(path.join(changeDir, 'decisions.yaml'), decisionsContent);

    const res = await runCLI(['change', 'archive', 'confirmed-change', '--yes', '--json'], { cwd: root });
    expect(res.exitCode, res.stdout + res.stderr).toBe(0);

    const archiveRoot = path.join(root, 'tspec', 'changes', 'archive');
    const archivedNames = await fs.readdir(archiveRoot);
    const archivedName = archivedNames.find((name) => name.endsWith('-confirmed-change'));
    expect(archivedName).toBeDefined();
    const archivedDir = path.join(archiveRoot, archivedName!);
    expect(await fs.readFile(path.join(archivedDir, 'decisions.yaml'), 'utf8')).toBe(decisionsContent);
    const files = await fs.readdir(archivedDir);
    expect(files.filter((file) => file.toLowerCase().includes('acceptance'))).toEqual([]);
  });

  it('still archives ordinary changes without review_contract or decisions.yaml', async () => {
    await createArchivableChange(root, 'ordinary-change', { reviewContract: false });
    const res = await runCLI(['change', 'archive', 'ordinary-change', '--yes', '--json'], { cwd: root });
    expect(res.exitCode, res.stdout + res.stderr).toBe(0);
    const archiveRoot = path.join(root, 'tspec', 'changes', 'archive');
    const archivedNames = await fs.readdir(archiveRoot);
    expect(archivedNames.some((name) => name.endsWith('-ordinary-change'))).toBe(true);
  });
});
