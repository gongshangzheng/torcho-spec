import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// These cases spawn the OpenSpec CLI for most assertions; the suite default of 10s
// is too tight on a slow volume and produces false reds. A hang still surfaces, later.
vi.setConfig({ testTimeout: 60_000 });

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

let root: string;
const capability = 'platform/session';
const purpose = 'Persist session state so clients can resume their work after reopening.';
const orgRequirement = '** Requirement: Org session\nThe system SHALL preserve ~state~.\n*** Scenario: Resume\n- *WHEN* reopening\n- *THEN* the previous state returns';
const mdRequirement = '### Requirement: Markdown session\nThe system SHALL retain state.\n#### Scenario: Resume\n- **WHEN** reopening\n- **THEN** the previous state returns';

async function write(relativePath: string[], content: string) {
  const file = path.join(root, 'tspec', ...relativePath);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
  return file;
}

async function json(args: string[]) {
  const result = await runCLI([...args, '--json'], { cwd: root });
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}

beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'tspec-org-cli-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

it('lists, shows and validates only the configured main spec format', async () => {
  await write(['config.yaml'], 'schema: spec-driven\n');
  const orgFile = await write(['specs', 'platform', 'session', 'spec.org'], `* Purpose\n${purpose}\n* Requirements\n${orgRequirement}`);
  await write(['specs', 'platform', 'session', 'spec.md'], `## Purpose\n${purpose}\n## Requirements\n${mdRequirement}`);
  await write(['specs', 'only-org', 'spec.org'], `* Purpose\n${purpose}\n* Requirements\n${orgRequirement}`);
  const listed = await json(['spec', 'list']);
  expect(listed.map(({ id }: { id: string }) => id).sort()).toEqual(['only-org', capability]);
  expect((await json(['spec', 'show', capability])).requirements).toEqual(['Markdown session']);
  await json(['spec', 'validate', capability, '--strict']);

  await write(['config.yaml'], 'schema: spec-driven-org\n');
  const selected = await json(['spec', 'list']);
  expect(selected.map(({ id }: { id: string }) => id).sort()).toEqual(['only-org', capability]);
  expect((await json(['spec', 'show', capability])).requirements).toEqual(['Org session']);
  expect((await json(['spec', 'show', capability, '--req', 'Org session'])).requirements[0]).toMatchObject({
    name: 'Org session',
    text: 'The system SHALL preserve ~state~.',
  });
  await json(['spec', 'validate', capability, '--strict']);
  await json(['spec', 'validate', '--all', '--strict']);

  await fs.rm(orgFile);
  const absent = await runCLI(['spec', 'show', capability], { cwd: root });
  expect(absent.exitCode).toBe(1);
  expect(absent.stderr).toContain('spec.org');
  const invalid = await runCLI(['spec', 'validate', capability, '--strict'], { cwd: root });
  expect(invalid.exitCode).toBe(1);
  expect(invalid.stderr + invalid.stdout).toContain(`Unknown item '${capability}'`);
  expect((await json(['spec', 'list'])).map(({ id }: { id: string }) => id)).toEqual(['only-org']);
});

it('uses the change schema for proposal and delta even when the project defaults to Markdown', async () => {
  await write(['config.yaml'], 'schema: spec-driven\n');
  const change = ['changes', 'org-change'];
  await write(
    [...change, '.tspec.yaml'],
    [
      'schema: spec-driven-org',
      'id: 33333333-3333-4333-8333-333333333301',
      'slug: org-change',
      'state: active',
      'created: 2026-12-27',
      '',
    ].join('\n')
  );
  const orgProposal = await write([...change, 'proposal.org'], '#+TITLE: Org change\n* Why\nUse Org.\n* What Changes\nRead native artifacts.\n');
  await write([...change, 'proposal.md'], '# Other title\n');
  const orgDelta = await write([...change, 'specs', 'platform', 'session', 'spec.org'], `* ADDED Requirements\n${orgRequirement}`);
  await write([...change, 'specs', 'platform', 'session', 'spec.md'], `## ADDED Requirements\n${mdRequirement}`);
  const shown = await json(['change', 'show', 'org-change']);
  expect(shown.changes[0]).toMatchObject({ change: 'org-change', state: 'active' });
  const diff = await json(['spec', 'diff', capability, '--change', 'org-change']);
  expect(diff.changes).toMatchObject([{ operation: 'ADDED', requirementName: 'Org session' }]);
  expect((await json(['change', 'list'])).changes.map(({ name }: { name: string }) => name)).toContain('org-change');
  await json(['change', 'validate', 'org-change', '--strict']);
  await fs.rm(orgDelta);
  const noDeltas = await runCLI(['change', 'validate', 'org-change', '--strict'], { cwd: root });
  expect(noDeltas.exitCode).toBe(1);
  expect(noDeltas.stderr + noDeltas.stdout).toMatch(/at least one delta/i);
  await fs.rm(orgProposal);
  const proposalStatus = await json(['status', '--change', 'org-change']);
  expect(proposalStatus.artifacts.find((artifact: { id: string }) => artifact.id === 'proposal')).toMatchObject({
    outputPath: 'proposal.org',
    status: 'ready',
  });
});
