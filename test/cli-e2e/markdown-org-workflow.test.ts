import { expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCLI } from '../helpers/run-cli.js';

it.each(['markdown', 'org'] as const)('plans and validates a nested capability using %s', async (format) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-format-journey-'));
  const org = format === 'org';
  const extension = org ? 'org' : 'md';
  const name = 'retain-session';
  const capability = 'platform/session';
  const run = (args: string[]) => runCLI(args, { cwd });
  const json = async (args: string[]) => {
    const result = await run([...args, '--json']);
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };

  try {
    const init = await run(['init', '--tools', 'none']);
    expect(init.exitCode, init.stdout + init.stderr).toBe(0);
    await fs.writeFile(path.join(cwd, 'tspec', 'config.yaml'), `schema: ${org ? 'spec-driven-org' : 'spec-driven'}\n`);
    const created = await json(['change', 'new', name, '--clarified']);
    expect(created.change.schema).toBe(org ? 'spec-driven-org' : 'spec-driven');
    const changeDir = created.change.path;
    const showArtifacts = async () => (await json(['change', 'show', name, '--artifacts'])).changes[0];
    expect((await showArtifacts()).artifacts.map(({ status }: { status: string }) => status)).toEqual(
      org ? ['created', 'ready', 'ready', 'blocked', 'blocked'] : ['created', 'ready', 'ready', 'blocked']
    );

    const heading = (level: number) => org ? '*'.repeat(level) : '#'.repeat(level + 1);
    const bold = org ? '*' : '**';
    const body = org ? 'The system SHALL retain ~state~.' : 'The system SHALL retain `state`.';
    const requirement = [
      `${heading(2)} Requirement: Retain session`, body,
      `${heading(3)} Scenario: Resume`, `- ${bold}WHEN${bold} reopening`, `- ${bold}THEN${bold} state returns`,
    ];
    const eol = org ? '\r\n' : '\n';
    const proposal = [
      `${heading(1)} Why`, 'Users lose session state when reopening, so they need to resume their work.',
      `${heading(1)} What Changes`, 'Retain session state across restarts.',
    ].join(eol);
    await fs.writeFile(path.join(changeDir, `proposal.${extension}`), proposal);
    const deltaDir = path.join(changeDir, 'specs', 'platform', 'session');
    const mainDir = path.join(cwd, 'tspec', 'specs', 'platform', 'session');
    await fs.mkdir(deltaDir, { recursive: true });
    await fs.mkdir(mainDir, { recursive: true });
    const deltaPath = path.join(deltaDir, `spec.${extension}`);
    await fs.writeFile(deltaPath, [`${heading(1)} ADDED Requirements`, ...requirement].join(eol));
    if (org) await fs.writeFile(path.join(deltaDir, 'spec.md'), '## ADDED Requirements\n### Requirement: Markdown decoy\n');
    await fs.writeFile(path.join(mainDir, `spec.${extension}`), [
      `${heading(1)} Purpose`, 'Help users resume their previous session after reopening the application.',
      `${heading(1)} Requirements`, ...requirement,
    ].join(eol));

    const planned = await showArtifacts();
    expect(planned.artifacts.find((entry: { id: string }) => entry.id === 'specs')).toMatchObject({
      status: 'created',
    });
    expect(planned.artifacts.find((entry: { id: string }) => entry.id === 'tasks')).toMatchObject({
      status: org ? 'ready' : 'blocked',
    });
    const listed = (await json(['spec', 'list'])) as Array<{ id: string; title: string }>;
    expect(listed.map(({ id }) => id)).toEqual([capability]);
    expect((await json(['spec', 'show', capability, '--req', 'Retain session'])).requirements[0].text).toBe(body);
    expect(await json(['spec', 'diff', capability, '--change', name])).toMatchObject({
      capability,
      change: name,
      changes: [{ operation: 'ADDED', requirementName: 'Retain session' }],
    });
    expect((await json(['change', 'show', name])).changes[0]).toMatchObject({ change: name });
    const raw = await run(['change', 'show', name]);
    expect(raw.exitCode).toBe(0);
    expect(raw.stdout).toContain(`CHANGE      ${name}`);
    await json(['change', 'validate', name, '--strict']);
    await json(['spec', 'validate', capability, '--strict']);
  } finally {
    await fs.rm(cwd, { recursive: true, force: true });
  }
}, 60_000);
