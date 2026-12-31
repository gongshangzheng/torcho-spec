import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import { runCLI } from '../helpers/run-cli.js';
import { FileSystemUtils } from '../../src/utils/file-system.js';
import { parseOrgTasksDocument } from '../../src/core/parsers/org-tasks.js';
import { readChangeLifecycleMetadata } from '../../src/core/change-metadata/lifecycle.js';

describe('artifact-workflow CLI commands', () => {
  let tempDir: string;
  let changesDir: string;

  const canonical = (targetPath: string): string => FileSystemUtils.canonicalizeExistingPath(targetPath);

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-artifact-workflow-'));
    changesDir = path.join(tempDir, 'tspec', 'changes');
    await fs.mkdir(changesDir, { recursive: true });
  });

  afterEach(async () => {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  /**
   * Gets combined output from CLI result (ora outputs to stdout).
   */
  function getOutput(result: { stdout: string; stderr: string }): string {
    return result.stdout + result.stderr;
  }

  /**
   * Normalizes path separators to forward slashes for cross-platform assertions.
   */
  function normalizePaths(str: string): string {
    return str.replace(/\\/g, '/');
  }

  async function detail(
    surface: string,
    keys: readonly string[],
    change: string,
    extra: string[] = [],
    env?: NodeJS.ProcessEnv
  ): Promise<Record<string, unknown>> {
    const values: Record<string, unknown> = {};
    for (const key of keys) {
      const result = await runCLI(
        ['change', 'show', change, '--artifact', surface, '--detail', key, '--json', ...extra],
        { cwd: tempDir, ...(env ? { env } : {}) }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);
      values[key] = (JSON.parse(result.stdout) as { detail: { value: unknown } }).detail.value;
    }
    return values;
  }

  async function instructionPage(id: string): Promise<string> {
    const result = await runCLI(['instruction', id, '--content', '--json'], { cwd: tempDir });
    expect(result.exitCode, getOutput(result)).toBe(0);
    return (JSON.parse(result.stdout) as { body: string }).body;
  }

  /**
   * Creates a test change with the specified artifacts completed.
   * Note: An "active" change requires at least a proposal.md file to be detected.
   * If no artifacts are specified, we create an empty proposal to make it detectable.
   */
  async function createTestChange(
    changeName: string,
    artifacts: ('proposal' | 'design' | 'specs' | 'tasks')[] = []
  ): Promise<string> {
    const changeDir = path.join(changesDir, changeName);
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven',
        `id: ${globalThis.crypto.randomUUID()}`,
        `slug: ${changeName}`,
        'state: active',
        'created: "2026-01-01"',
        '',
      ].join('\n')
    );

    // Always create proposal.md for the change to be detected as active
    // Content varies based on whether 'proposal' is in artifacts list
    const proposalContent = artifacts.includes('proposal')
      ? '## Why\nTest proposal content that is long enough.\n\n## What Changes\n- **test:** Something'
      : '## Why\nMinimal proposal.\n\n## What Changes\n- **test:** Placeholder';
    await fs.writeFile(path.join(changeDir, 'proposal.md'), proposalContent);

    if (artifacts.includes('design')) {
      await fs.writeFile(path.join(changeDir, 'design.md'), '# Design\n\nTechnical design.');
    }

    if (artifacts.includes('specs')) {
      // specs artifact uses glob pattern "specs/*.md" - files directly in specs/ directory
      const specsDir = path.join(changeDir, 'specs');
      await fs.mkdir(specsDir, { recursive: true });
      await fs.writeFile(path.join(specsDir, 'test-spec.md'), '## Purpose\nTest spec.');
    }

    if (artifacts.includes('tasks')) {
      await fs.writeFile(path.join(changeDir, 'tasks.md'), '## Tasks\n- [ ] Task 1');
    }

    return changeDir;
  }

  /**
   * Creates a complete Org-schema change: every planning artifact and a single
   * leaf task, so apply is ready and instructions resolve the `.org` format.
   */
  async function createOrgChange(changeName: string): Promise<string> {
    const changeDir = path.join(changesDir, changeName);
    await fs.mkdir(path.join(changeDir, 'specs', 'demo'), { recursive: true });
    await fs.writeFile(
      path.join(changeDir, '.tspec.yaml'),
      [
        'schema: spec-driven-org',
        `id: ${globalThis.crypto.randomUUID()}`,
        `slug: ${changeName}`,
        'state: active',
        'created: "2026-01-01"',
        '',
      ].join('\n')
    );
    await fs.writeFile(path.join(changeDir, 'proposal.org'), '* Why\nOrg proposal.\n');
    await fs.writeFile(path.join(changeDir, 'specs', 'demo', 'spec.org'), '* ADDED Requirements\n');
    await fs.writeFile(path.join(changeDir, 'design.org'), '* Context\nOrg design.\n');
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      [
        '#+TSPEC_TASK_MODEL: workflow-v1',
        '#+TODO: TODO DOING | DONE CANCELLED',
        '',
        '* TODO Item',
        ':PROPERTIES:',
        ':ID: item-1',
        ':END:',
        'Do it.',
        '',
        '** Criteria',
        'Pass.',
        '',
      ].join('\n')
    );
    return changeDir;
  }

  describe('instructions command', () => {
    it('keeps instructions available for missing companion outputs after a glob artifact is done', async () => {
      const schemaName = 'companion-outputs';
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', schemaName);
      const outputPath = 'reviews/*/notes.md';
      const template = '# Review\n\n## Findings\n';
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: ${schemaName}
version: 1
artifacts:
  - id: brief
    generates: brief.md
    description: Review brief
    template: brief.md
    requires: []
  - id: assessments
    generates: ${outputPath}
    description: Component assessments
    template: review.md
    instruction: Write an assessment for each affected component.
    requires: [brief]
  - id: signoff
    generates: signoff.md
    description: Review signoff
    template: signoff.md
    requires: [assessments]
`
      );
      await fs.writeFile(path.join(schemaDir, 'templates', 'brief.md'), '# Brief\n');
      await fs.writeFile(path.join(schemaDir, 'templates', 'review.md'), template);
      await fs.writeFile(path.join(schemaDir, 'templates', 'signoff.md'), '# Signoff\n');
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: ${schemaName}
context: Review both the API and UI components.
rules:
  assessments:
    - Preserve existing findings when adding a companion assessment.
`
      );
      const changeName = 'companion-review';
      const changeDir = path.join(changesDir, changeName);
      await fs.mkdir(changeDir, { recursive: true });
      await fs.writeFile(
        path.join(changeDir, '.tspec.yaml'),
        [
          `schema: ${schemaName}`,
          'id: 01950000-0000-7000-8000-000000000301',
          'slug: companion-review',
          'state: active',
          'created: "2026-01-01"',
          '',
        ].join('\n')
      );
      const briefPath = path.join(changeDir, 'brief.md');
      await fs.writeFile(briefPath, '# Brief\nReview the API and UI.\n');
      const apiPath = path.join(changeDir, 'reviews', 'api', 'notes.md');
      const uiPath = path.join(changeDir, 'reviews', 'ui', 'notes.md');

      const empty = (await runCLI(['change', 'show', changeName, '--artifacts', '--json'], { cwd: tempDir }));
      expect(empty.exitCode).toBe(0);
      expect(JSON.parse(empty.stdout).changes[0].artifacts).toMatchObject([
        { id: 'brief', status: 'created' },
        { id: 'assessments', status: 'ready' },
        { id: 'signoff', status: 'blocked', missingDeps: ['assessments'] },
      ]);

      // Fixture writes simulate authored outputs; the CLI only reports their state.
      const existingContent = '# Review\n\n## Findings\nKeep this API finding.\n';
      await fs.mkdir(path.dirname(apiPath), { recursive: true });
      await fs.writeFile(apiPath, existingContent);
      const partialRes = await runCLI(['change', 'show', changeName, '--artifacts', '--json'], { cwd: tempDir });
      expect(partialRes.exitCode).toBe(0);
      expect(JSON.parse(partialRes.stdout).changes[0].artifacts).toMatchObject([
        { id: 'brief', status: 'created' },
        { id: 'assessments', status: 'created' },
        { id: 'signoff', status: 'ready' },
      ]);
      const instructions = await detail(
        'assessments',
        ['instruction', 'context', 'rules', 'template', 'dependencies', 'outputPath', 'resolvedOutputPath', 'existingOutputPaths'],
        'companion-review'
      );
      expect(instructions).toMatchObject({
        instruction: 'Write an assessment for each affected component.',
        context: 'Review both the API and UI components.',
        rules: ['Preserve existing findings when adding a companion assessment.'],
        template,
        dependencies: [{ id: 'brief', done: true, path: 'brief.md' }],
        outputPath,
      });
      expect(canonical(String(instructions.resolvedOutputPath))).toBe(
        path.join(canonical(changeDir), outputPath)
      );
      expect((instructions.existingOutputPaths as string[]).map(canonical)).toEqual([canonical(apiPath)]);
      expect(instructions).not.toHaveProperty('skipped');
      await expect(fs.stat(uiPath)).rejects.toMatchObject({ code: 'ENOENT' });

      await fs.mkdir(path.dirname(uiPath), { recursive: true });
      await fs.writeFile(uiPath, '# Review\n\n## Findings\nNew UI finding.\n');
      const expandedRes = await runCLI(['change', 'show', changeName, '--artifacts', '--json'], { cwd: tempDir });
      expect(expandedRes.exitCode).toBe(0);
      expect(JSON.parse(expandedRes.stdout).changes[0].artifacts).toEqual(
        JSON.parse(partialRes.stdout).changes[0].artifacts
      );
      expect(await fs.readFile(apiPath, 'utf-8')).toBe(existingContent);
      await expect(fs.stat(path.join(changeDir, 'signoff.md'))).rejects.toMatchObject({ code: 'ENOENT' });

      await fs.unlink(briefPath);
      const missingRes = await runCLI(['change', 'show', changeName, '--artifacts', '--json'], { cwd: tempDir });
      expect(missingRes.exitCode).toBe(0);
      expect(
        JSON.parse(missingRes.stdout).changes[0].artifacts.find((artifact: any) => artifact.id === 'assessments')
      ).toMatchObject({
        status: 'created',
      });
      expect((await detail('assessments', ['dependencies'], 'companion-review')).dependencies).toMatchObject([
        { id: 'brief', done: false, path: 'brief.md' },
      ]);
    }, 60_000);

    it('shows the proposal instruction for a scaffolded change', async () => {
      // Create empty change directory (no proposal.md)
      const changeDir = path.join(changesDir, 'scaffolded-change');
      await fs.mkdir(changeDir, { recursive: true });
      await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven\n');

      const result = await runCLI(
        ['change', 'show', 'scaffolded-change', '--artifact', 'proposal', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);
      expect(JSON.parse(result.stdout).detail.key).toBe('instruction');
      expect(typeof JSON.parse(result.stdout).detail.value).toBe('string');
      const template = await detail('proposal', ['template'], 'scaffolded-change');
      expect(template.template).toContain('## ');
    });

    it('shows the design instruction', async () => {
      await createTestChange('instr-change');

      const result = await runCLI(
        ['change', 'show', 'instr-change', '--artifact', 'design', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);
      expect(JSON.parse(result.stdout).detail.key).toBe('instruction');
      const template = await detail('design', ['template'], 'instr-change');
      expect(template.template).toContain('## ');
    });

    it('shows blocked warning for artifact with unmet dependencies', async () => {
      // tasks depends on design and specs, which are not done yet
      await createTestChange('blocked-change');

      const result = await runCLI(
        ['change', 'show', 'blocked-change', '--artifact', 'tasks', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);
      expect(JSON.parse(result.stdout).detail.key).toBe('instruction');
      const deps = await detail('tasks', ['dependencies'], 'blocked-change');
      expect((deps.dependencies as Array<{ done: boolean }>).some((d) => !d.done)).toBe(true);
    });

    it('renders the Org syntax card for .org artifacts of an Org schema', async () => {
      await createOrgChange('org-card-change');

      const result = await runCLI(['change', 'show', 'org-card-change', '--artifact', 'design', '--detail', 'syntaxHint'], {
        cwd: tempDir,
      });
      expect(result.exitCode, getOutput(result)).toBe(0);
      expect(result.stdout).toContain('#+BEGIN_SRC');
      expect(result.stdout).toContain('$HOME/...');
      expect(result.stdout).toContain('MUST use Org syntax');
      expect(result.stdout).toContain('never write Markdown syntax');
      expect((await detail('design', ['instruction'], 'org-card-change')).instruction).toContain(
        'Org syntax only: this change .org document MUST use Org syntax'
      );

      const json = await runCLI(
        ['change', 'show', 'org-card-change', '--artifact', 'design', '--detail', 'template', '--json'],
        { cwd: tempDir }
      );
      expect(json.exitCode, getOutput(json)).toBe(0);
      const payload = JSON.parse(json.stdout);
      expect(payload.detail.key).toBe('template');
      expect(payload.detail.value).toContain('Org syntax only');

      await createTestChange('md-card-change', ['proposal']);
      const markdown = await runCLI(['change', 'show', 'md-card-change', '--artifact', 'design', '--detail', 'syntaxHint', '--json'], {
        cwd: tempDir,
      });
      expect(markdown.exitCode).toBe(1);
      expect(JSON.parse(markdown.stdout).status[0].message).toContain('Unknown artifact detail key');
    });

    it('outputs JSON for an instruction detail', async () => {
      await createTestChange('json-instr', ['proposal']);

      const result = await runCLI(
        ['change', 'show', 'json-instr', '--artifact', 'design', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');

      const json = JSON.parse(result.stdout);
      expect(json.detail.key).toBe('instruction');
      expect(typeof json.detail.value).toBe('string');
      expect(json.detail.value.length).toBeGreaterThan(0);
      const values = await detail('design', ['template', 'dependencies'], 'json-instr');
      expect(typeof values.template).toBe('string');
      expect(Array.isArray(values.dependencies)).toBe(true);
    });

    it('errors when --detail is used without --artifact', async () => {
      await createTestChange('test-change');

      const result = await runCLI(
        ['change', 'show', 'test-change', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      const output = getOutput(result);
      expect(output).toContain('--detail option requires --artifact');
    });

    it('errors for unknown artifact', async () => {
      await createTestChange('test-change');

      const result = await runCLI(
        ['change', 'show', 'test-change', '--artifact', 'unknown-artifact', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      const output = getOutput(result);
      expect(output).toContain("Artifact 'unknown-artifact' not found");
      expect(output).toContain('Valid artifacts');
    });

    it('accepts digit-leading change names that exist on disk (#1308)', async () => {
      await createTestChange('2026-07-04-voice-copilot-v1', ['proposal']);

      const result = await runCLI(
        ['change', 'show', '2026-07-04-voice-copilot-v1', '--artifact', 'design', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({
        changeName: '2026-07-04-voice-copilot-v1',
        artifactId: 'design',
      });
    });
  });

  describe('schema templates command', () => {
    it('shows template paths for default schema', async () => {
      const result = await runCLI(['schema', 'templates'], { cwd: tempDir });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Schema: spec-driven');
      expect(result.stdout).toContain('proposal:');
      expect(result.stdout).toContain('design:');
      expect(result.stdout).toContain('specs:');
      expect(result.stdout).toContain('tasks:');
    });

    it('shows template paths for specified schema', async () => {
      const result = await runCLI(['schema', 'templates', '--schema', 'spec-driven'], { cwd: tempDir });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Schema: spec-driven');
      expect(result.stdout).toContain('proposal:');
      expect(result.stdout).toContain('design:');
    });

    it('outputs JSON mapping of templates', async () => {
      const result = await runCLI(['schema', 'templates', '--json'], { cwd: tempDir });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');

      const json = JSON.parse(result.stdout);
      expect(json.proposal).toBeDefined();
      expect(json.proposal.path).toContain('proposal.org');
      expect(json.proposal.source).toBe('package');
    });

    it('errors for unknown schema', async () => {
      const result = await runCLI(['schema', 'templates', '--schema', 'nonexistent'], { cwd: tempDir });
      expect(result.exitCode).toBe(1);
      const output = getOutput(result);
      expect(output).toContain("Schema 'nonexistent' not found");
    });
  });

  it('keeps Markdown when configured and resolves the opt-in Org workflow', async () => {
    await fs.writeFile(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven\n');
    const runJson = async (args: string[]) => {
      const result = await runCLI([...args, '--json'], { cwd: tempDir });
      expect(result.exitCode, getOutput(result)).toBe(0);
      return JSON.parse(result.stdout);
    };
    const showArtifacts = async (name: string) =>
      (await runJson(['change', 'show', name, '--artifacts'])).changes[0];
    const markdown = await runJson(['change', 'new', 'markdown-change', '--clarified']);
    expect(markdown.change.schema).toBe('spec-driven');
    const before = await showArtifacts('markdown-change');
    expect(before.artifacts.map(({ id }: { id: string }) => id)).toContain('tasks');

    await fs.writeFile(path.join(tempDir, 'tspec', 'config.yaml'), 'schema: spec-driven-org\n');
    const org = await runJson(['change', 'new', 'org-change', '--clarified']);
    expect(org.change.schema).toBe('spec-driven-org');
    const changeDir = org.change.path;
    await fs.writeFile(path.join(changeDir, 'proposal.org'), '* Why\nUse the native Org workflow.\n');
    await fs.writeFile(path.join(changeDir, 'design.md'), '## Context\nWrong format.\n');
    const specDir = path.join(changeDir, 'specs', 'platform', 'session');
    await fs.mkdir(specDir, { recursive: true });
    await fs.writeFile(path.join(specDir, 'spec.org'), '* ADDED Requirements\n');

    const selected = await showArtifacts('org-change');
    expect(selected.artifacts.map(({ id }: { id: string }) => id))
      .toEqual(['proposal', 'specs', 'design', 'fsm', 'tasks']);
    expect(Object.fromEntries(selected.artifacts.map(({ id, status }: { id: string; status: string }) => [id, status])))
      .toEqual({ proposal: 'created', specs: 'created', design: 'ready', fsm: 'ready', tasks: 'ready' });
    const templates = await runJson(['schema', 'templates', '--schema', 'spec-driven-org']);
    for (const [id, output, sample] of [
      ['proposal', 'proposal.org', '* Why'],
      ['specs', 'specs/**/spec.org', '* ADDED Requirements'],
      ['design', 'design.org', '* Context'],
      ['fsm', 'fsms/*.mmd', 'stateDiagram-v2'],
      ['tasks', 'tasks.org', ':ID:'],
    ]) {
      const values = await detail(id, ['outputPath', 'template'], 'org-change');
      expect(values.outputPath).toBe(output);
      expect(String(values.template)).toContain(sample);
      expect(templates[id].source).toBe('package');
      expect(path.basename(templates[id].path)).toBe(
        id === 'specs' ? 'spec.org' : id === 'fsm' ? 'fsm.mmd' : output
      );
    }
    expect(templates.tasks).toBeDefined();
    const tasksTemplate = await fs.readFile(templates.tasks.path, 'utf-8');
    expect(tasksTemplate).toMatch(/^#\+STARTUP: num\r?$/m);
    expect(tasksTemplate).toMatch(/^#\+TSPEC_TASK_MODEL: workflow-v1\r?$/m);
    expect(tasksTemplate).toMatch(/^#\+TODO: TODO DOING VERIFY WAITING \| DONE CANCELLED ABORTED\r?$/m);
    expect(tasksTemplate).toMatch(/^\* TODO Deployment\r?$/m);
    expect(tasksTemplate).not.toMatch(/^\*+ Description\r?$/m);
    expect(tasksTemplate).not.toContain(':TASK_ID:');
    expect(tasksTemplate).toMatch(/^\*\*\* Criteria\r?$/m);
    const designInstructions = await detail('design', ['instruction'], 'org-change');
    expect(designInstructions.instruction).toContain('Document task dependencies and independent verification evidence');
    const tasksInstructions = await detail('tasks', ['instruction'], 'org-change');
    expect(tasksInstructions.instruction).toContain('workflow-v1');
    expect(tasksInstructions.instruction).toContain('tspec instruction tasks --content');
    expect(tasksInstructions.instruction).toContain('tspec instruction tasks.properties --content');
    expect(tasksInstructions.instruction).toContain('tspec instruction tasks.workflow-v1 --content');
    expect(tasksInstructions.instruction).toContain('tspec instruction tasks.authoring --content');
    expect(tasksInstructions.instruction).toContain('tspec instruction tasks.acceptance --content');
    expect(tasksInstructions.instruction).toContain(':ACCEPTANCE_FOR:');
    expect(tasksInstructions.instruction).not.toContain('plain group');
    expect(tasksInstructions.instruction).not.toContain('TASK_ID');
    const tasksPage = await instructionPage('tasks');
    expect(tasksPage).toContain('smallest coherent behavior');
    const authoringPage = await instructionPage('tasks.authoring');
    expect(authoringPage).toContain('--preview');
    expect(authoringPage).toContain('--preview-hash');
    await fs.writeFile(path.join(changeDir, 'design.org'), '* Context\nOrg design.\n');
    await fs.writeFile(
      path.join(changeDir, 'tasks.org'),
      '#+TSPEC_TASK_MODEL: workflow-v1\n#+TODO: TODO DOING | DONE CANCELLED\n* TODO Item\n:PROPERTIES:\n:ID: item-1\n:END:\nDo\n** Criteria\nPass\n'
    );
    const applyInstructions = await detail('apply', ['instruction'], 'org-change');
    expect(applyInstructions.instruction).toContain('tspec task ready');
    expect(applyInstructions.instruction).toContain('tspec instruction apply --content');
    expect(applyInstructions.instruction).toContain('tspec instruction tasks.acceptance --content');
    const applyPage = await instructionPage('apply');
    expect(applyPage).toContain('tspec task submit');
    expect(applyPage).toContain('tspec task ready');
    const acceptancePage = await instructionPage('tasks.acceptance');
    expect(acceptancePage).toContain('tspec task evidence');
    expect(acceptancePage).toContain('tspec task submit');
    expect(acceptancePage).toContain('tspec task accept');
    expect(acceptancePage).toContain('tspec task reopen');
    expect(acceptancePage).toContain('tspec task cancel');
    expect(acceptancePage).toContain('tspec task ready');
    const existing = await showArtifacts('markdown-change');
    expect(existing.artifacts).toEqual(before.artifacts);
  }, 60_000);

  describe('new change command', () => {
    it('prints a zero-write clarification prompt when --clarified is omitted', async () => {
      const before = await fs.readdir(changesDir);
      const textResult = await runCLI(['change', 'new', 'draft-only'], { cwd: tempDir });
      expect(textResult.exitCode).toBe(0);
      const lines = textResult.stdout.trimEnd().split(/\r?\n/);
      expect(lines.length).toBeLessThanOrEqual(3);
      expect(textResult.stdout).toContain('tspec instruction clarify');
      expect(textResult.stdout).toContain('tspec change new draft-only --clarified');
      expect(await fs.readdir(changesDir)).toEqual(before);

      const jsonResult = await runCLI(['change', 'new', 'draft-only', '--json'], { cwd: tempDir });
      expect(jsonResult.exitCode).toBe(0);
      const payload = JSON.parse(jsonResult.stdout) as {
        status: string;
        prompt: string;
        instructions: string;
        create: string;
        shape: { schema: string; artifacts: string[] };
      };
      expect(payload.status).toBe('clarification_required');
      expect(payload.prompt.split(/\r?\n/).length).toBeLessThanOrEqual(3);
      expect(payload.instructions).toBe('tspec instruction clarify');
      expect(payload.create).toBe('tspec change new draft-only --clarified');
      expect(payload.shape.schema).toBe('spec-driven-org');
      expect(Array.isArray(payload.shape.artifacts)).toBe(true);
      expect(payload.shape.artifacts).toEqual(['proposal']);
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('keeps --artifacts in the zero-write clarification shape', async () => {
      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        ['change', 'new', 'artifact-selection', '--artifacts', 'proposal,specs', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);
      const payload = JSON.parse(result.stdout) as {
        status: string;
        create: string;
        shape: { schema: string; artifacts: string[] };
      };
      expect(payload.status).toBe('clarification_required');
      expect(payload.create).toBe(
        'tspec change new artifact-selection --clarified --artifacts proposal,specs'
      );
      expect(payload.shape.artifacts).toEqual(['proposal', 'specs']);
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('returns the same zero-write prompt shape for existing and missing names', async () => {
      await createTestChange('existing-hidden-shape');
      const existing = await runCLI(['change', 'new', 'existing-hidden-shape', '--json'], { cwd: tempDir });
      const missing = await runCLI(['change', 'new', 'missing-hidden-shape', '--json'], { cwd: tempDir });
      expect(existing.exitCode).toBe(0);
      expect(missing.exitCode).toBe(0);
      const existingPayload = JSON.parse(existing.stdout) as Record<string, unknown>;
      const missingPayload = JSON.parse(missing.stdout) as Record<string, unknown>;
      expect(Object.keys(existingPayload)).toEqual(Object.keys(missingPayload));
      expect(existingPayload.status).toBe('clarification_required');
      expect(existingPayload.prompt).toBe(missingPayload.prompt);
      expect(existingPayload.instructions).toBe(missingPayload.instructions);
      expect(existingPayload.shape).toEqual(missingPayload.shape);
    });

    it('creates a new change directory', async () => {
      const result = await runCLI(['change', 'new', 'my-new-feature', '--clarified'], { cwd: tempDir });
      expect(result.exitCode).toBe(0);
      const output = getOutput(result);
      expect(output).toContain("Created change 'my-new-feature'");

      const changeDir = path.join(changesDir, 'my-new-feature');
      const stat = await fs.stat(changeDir);
      expect(stat.isDirectory()).toBe(true);

      const metadata = await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8');
      expect(metadata).not.toContain('skip_specs');

      const proposal = await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf-8');
      expect(proposal).toBe(
        await fs.readFile(path.join(__dirname, '../../schemas/spec-driven-org/templates/proposal.org'), 'utf-8')
      );
    });

    it('generates requested templates from the target schema', async () => {
      const result = await runCLI(
        [
          'change', 'new', 'template-contract', '--clarified', '--schema', 'spec-driven-org',
          '--artifacts', 'proposal,specs,design,tasks',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);

      const changeDir = path.join(changesDir, 'template-contract');
      const schemaTemplateDir = path.join(__dirname, '../../schemas/spec-driven-org/templates');
      expect(await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf-8')).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'proposal.org'), 'utf-8')
      );
      expect(await fs.readFile(path.join(changeDir, 'specs', 'template-contract', 'spec.org'), 'utf-8')).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'spec.org'), 'utf-8')
      );
      expect(await fs.readFile(path.join(changeDir, 'design.org'), 'utf-8')).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'design.org'), 'utf-8')
      );
      expect(await fs.readFile(path.join(changeDir, 'tasks.org'), 'utf-8')).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'tasks.org'), 'utf-8')
      );
      expect(await fs.readdir(changeDir)).not.toContain('proposal.md');
      expect(await fs.readdir(changeDir)).not.toContain('design.md');
      expect(await fs.readdir(changeDir)).not.toContain('tasks.md');

      const tasksContent = await fs.readFile(path.join(changeDir, 'tasks.org'), 'utf-8');
      const parsedTasks = parseOrgTasksDocument(tasksContent, 'tasks.org');
      expect(parsedTasks.tasks.length).toBeGreaterThan(0);
      expect(parsedTasks.tasks.every((entry) => entry.task.state === 'TODO')).toBe(true);
      expect(tasksContent).not.toMatch(/^\*\*+ Evidences$/m);
    });

    it('generates requested markdown templates from spec-driven without prefilled completion', async () => {
      const result = await runCLI(
        [
          'change', 'new', 'md-template-contract', '--clarified', '--schema', 'spec-driven',
          '--artifacts', 'proposal,specs,design,tasks',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);

      const changeDir = path.join(changesDir, 'md-template-contract');
      const schemaTemplateDir = path.join(__dirname, '../../schemas/spec-driven/templates');
      expect(await fs.readFile(path.join(changeDir, 'proposal.md'), 'utf-8')).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'proposal.md'), 'utf-8')
      );
      expect(await fs.readFile(path.join(changeDir, 'specs', 'md-template-contract', 'spec.md'), 'utf-8')).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'spec.md'), 'utf-8')
      );
      expect(await fs.readFile(path.join(changeDir, 'design.md'), 'utf-8')).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'design.md'), 'utf-8')
      );
      const tasksContent = await fs.readFile(path.join(changeDir, 'tasks.md'), 'utf-8');
      expect(tasksContent).toBe(
        await fs.readFile(path.join(schemaTemplateDir, 'tasks.md'), 'utf-8')
      );
      expect(tasksContent).not.toMatch(/^\s*-\s*\[[xX]\]/m);
      expect(await fs.readdir(changeDir)).not.toContain('proposal.org');
      expect(await fs.readdir(changeDir)).not.toContain('design.org');
      expect(await fs.readdir(changeDir)).not.toContain('tasks.org');
    });

    it('keeps --artifacts proposal,specs,design,tasks zero-write when --clarified is omitted', async () => {
      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        [
          'change', 'new', 'all-artifacts-unclarified', '--schema', 'spec-driven',
          '--artifacts', 'proposal,specs,design,tasks', '--json',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);
      const payload = JSON.parse(result.stdout) as {
        status: string;
        create: string;
        shape: { schema: string; artifacts: string[] };
      };
      expect(payload.status).toBe('clarification_required');
      expect(payload.shape).toEqual({
        schema: 'spec-driven',
        artifacts: ['proposal', 'specs', 'design', 'tasks'],
      });
      expect(payload.create).toBe(
        'tspec change new all-artifacts-unclarified --clarified --schema spec-driven --artifacts proposal,specs,design,tasks'
      );
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('uses the resolved custom schema directory and concrete specs filename', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'custom-folder-schema');
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: internal-custom-name
version: 1
artifacts:
  - id: proposal
    generates: proposal.org
    description: Proposal
    template: proposal.org
    requires: []
  - id: specs
    generates: 'specs\\**\\capability.org'
    description: Specs
    template: spec-template.org
    requires: [proposal]
`
      );
      const customProposal = '#+TITLE: Custom Proposal Skeleton\n\n* Why\n# Custom why\n';
      const customSpec = '#+TITLE: Custom Spec Skeleton\n\n* ADDED Requirements\n';
      await fs.writeFile(path.join(schemaDir, 'templates', 'proposal.org'), customProposal);
      await fs.writeFile(path.join(schemaDir, 'templates', 'spec-template.org'), customSpec);

      const result = await runCLI(
        [
          'change', 'new', 'custom-real-template', '--clarified',
          '--schema', 'custom-folder-schema', '--artifacts', 'proposal,specs',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);

      const changeDir = path.join(changesDir, 'custom-real-template');
      expect(await fs.readFile(path.join(changeDir, 'proposal.org'), 'utf-8')).toBe(customProposal);
      expect(await fs.readFile(path.join(changeDir, 'specs', 'custom-real-template', 'capability.org'), 'utf-8')).toBe(customSpec);
    });

    it('rejects empty and trailing-comma entries in --artifacts without writing', async () => {
      const before = await fs.readdir(changesDir);
      for (const value of ['', 'proposal,', 'proposal, ,specs']) {
        const result = await runCLI(
          ['change', 'new', 'empty-artifact-entry', '--clarified', '--artifacts', value, '--json'],
          { cwd: tempDir }
        );
        expect(result.exitCode, `value=${JSON.stringify(value)}`).toBe(1);
        expect(JSON.parse(result.stdout).status[0].message).toContain("Unknown artifact ''");
      }
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('rejects an artifact absent from the target schema with or without --clarified', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'proposal-only');
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: proposal-only
version: 1
artifacts:
  - id: proposal
    generates: proposal.org
    description: Proposal
    template: proposal.org
    requires: []
`
      );
      await fs.writeFile(path.join(schemaDir, 'templates', 'proposal.org'), '#+TITLE: Proposal\n');

      const before = await fs.readdir(changesDir);
      for (const extra of [[], ['--clarified']] as const) {
        const result = await runCLI(
          ['change', 'new', 'absent-artifact', '--schema', 'proposal-only', '--artifacts', 'proposal,specs', ...extra, '--json'],
          { cwd: tempDir }
        );
        expect(result.exitCode, extra.join(' ')).toBe(1);
        expect(JSON.parse(result.stdout).status[0].message).toContain(
          "Unknown artifact 'specs' for schema 'proposal-only'. Available artifacts: proposal"
        );
      }
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('rejects an unknown artifact with --clarified without writing', async () => {
      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        ['change', 'new', 'unknown-artifact-clarified', '--clarified', '--artifacts', 'proposal,unknown', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain("Unknown artifact 'unknown'");
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('rejects when a later requested artifact already exists and preserves original files', async () => {
      const changeDir = path.join(changesDir, 'existing-artifact-change');
      const existingSpecPath = path.join(changeDir, 'specs', 'existing-artifact-change', 'spec.org');
      const sentinel = '#+TITLE: User Edited Spec\n';
      await fs.mkdir(path.dirname(existingSpecPath), { recursive: true });
      await fs.writeFile(existingSpecPath, sentinel);

      const result = await runCLI(
        [
          'change', 'new', 'existing-artifact-change', '--clarified',
          '--schema', 'spec-driven-org', '--artifacts', 'proposal,specs', '--json',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain("Artifact 'specs' already exists");
      expect(await fs.readFile(existingSpecPath, 'utf-8')).toBe(sentinel);
      await expect(fs.lstat(path.join(changeDir, 'proposal.org'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(fs.lstat(path.join(changeDir, '.tspec.yaml'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });

    it('rejects a dangling symlink at an artifact output path without overwriting it', async () => {
      const changeDir = path.join(changesDir, 'dangling-artifact-change');
      const proposalPath = path.join(changeDir, 'proposal.org');
      await fs.mkdir(changeDir, { recursive: true });
      await fs.symlink(path.join(tempDir, 'does-not-exist.org'), proposalPath);

      const result = await runCLI(
        [
          'change', 'new', 'dangling-artifact-change', '--clarified',
          '--schema', 'spec-driven-org', '--artifacts', 'proposal', '--json',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain('Cannot verify dangling symbolic link');
      expect((await fs.lstat(proposalPath)).isSymbolicLink()).toBe(true);
    });

    it('rejects when a later template file is missing without leaving earlier artifacts', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'missing-later-template');
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: missing-later-template
version: 1
artifacts:
  - id: proposal
    generates: proposal.org
    description: Proposal
    template: proposal.org
    requires: []
  - id: tasks
    generates: tasks.org
    description: Tasks
    template: tasks.org
    requires: [proposal]
`
      );
      await fs.writeFile(path.join(schemaDir, 'templates', 'proposal.org'), '#+TITLE: Proposal\n');

      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        [
          'change', 'new', 'missing-later-change', '--clarified',
          '--schema', 'missing-later-template', '--artifacts', 'proposal,tasks', '--json',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain(
        "Template file 'tasks.org' not found for artifact 'tasks'"
      );
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('rejects template paths escaping the schema templates directory', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'escape-template');
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(path.join(schemaDir, 'outside.org'), '#+TITLE: Outside\n');
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: escape-template
version: 1
artifacts:
  - id: proposal
    generates: proposal.org
    description: Proposal
    template: ../outside.org
    requires: []
`
      );

      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        [
          'change', 'new', 'escape-template-change', '--clarified',
          '--schema', 'escape-template', '--artifacts', 'proposal', '--json',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain(
        'template field must be a relative path inside its allowed directory'
      );
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('rejects non-specs glob outputs during template generation', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'glob-design');
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(path.join(schemaDir, 'templates', 'design.org'), '#+TITLE: Design\n');
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: glob-design
version: 1
artifacts:
  - id: design
    generates: 'docs/**/*.org'
    description: Design
    template: design.org
    requires: []
`
      );

      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        [
          'change', 'new', 'glob-design-change', '--clarified',
          '--schema', 'glob-design', '--artifacts', 'design', '--json',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain('not supported by template generation');
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('rejects an unknown artifact without writing', async () => {
      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        ['change', 'new', 'unknown-artifact', '--artifacts', 'proposal,unknown', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain("Unknown artifact 'unknown'");
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

    it('rejects a missing template before creating the change directory', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'missing-template');
      await fs.mkdir(schemaDir, { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: missing-template
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    description: Proposal
    template: proposal.md
    requires: []
`
      );

      const before = await fs.readdir(changesDir);
      const result = await runCLI(
        [
          'change', 'new', 'missing-template-change', '--clarified', '--schema', 'missing-template', '--json',
        ],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(result.stdout).status[0].message).toContain(
        "Template file 'proposal.md' not found for artifact 'proposal'"
      );
      expect(await fs.readdir(changesDir)).toEqual(before);
    });

  it('writes lifecycle metadata, prints an authoring next hint, and fails validation with path and line', async () => {
      const before = await fs.readdir(changesDir);
      const clarify = await runCLI(['change', 'new', 'lifecycle-demo'], { cwd: tempDir });
      expect(clarify.exitCode, getOutput(clarify)).toBe(0);
      expect(await fs.readdir(changesDir)).toEqual(before);

      const created = await runCLI(
        [
          'change', 'new', 'lifecycle-demo', '--clarified',
          '--schema', 'spec-driven-org', '--artifacts', 'proposal,specs,design,tasks',
        ],
        { cwd: tempDir }
      );
      expect(created.exitCode, getOutput(created)).toBe(0);
      const output = getOutput(created);
      expect(output).toContain('Next: tspec instruction proposal --content');
      expect(output).not.toContain('tspec status --change');

      const changeDir = path.join(changesDir, 'lifecycle-demo');
      const status = readChangeLifecycleMetadata(changeDir);
      expect(status.kind).toBe('valid');
      if (status.kind !== 'valid') throw new Error('expected valid lifecycle metadata');
      expect(status.metadata.slug).toBe('lifecycle-demo');
      expect(status.metadata.state).toBe('planning');
      expect(status.metadata.schema).toBe('spec-driven-org');
      expect(status.metadata.created).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(status.metadata.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );

      const tasksContent = await fs.readFile(path.join(changeDir, 'tasks.org'), 'utf-8');
      expect(tasksContent).toContain('tspec/changes/<change>/tasks.org');
      expect(tasksContent).toContain('tspec task next --start');
      expect(tasksContent).not.toContain('openspec/');
      expect(tasksContent).not.toContain('openspec task next --start');

      const jsonCreated = await runCLI(
        ['change', 'new', 'lifecycle-json-demo', '--clarified', '--schema', 'spec-driven-org', '--json'],
        { cwd: tempDir }
      );
      expect(jsonCreated.exitCode, getOutput(jsonCreated)).toBe(0);
      const jsonPayload = JSON.parse(jsonCreated.stdout) as {
        change: { id: string; schema: string; metadataPath: string };
        next: string;
      };
      expect(jsonPayload.next).toBe('tspec instruction proposal --content');
      const jsonStatus = readChangeLifecycleMetadata(path.join(changesDir, 'lifecycle-json-demo'));
      expect(jsonStatus.kind).toBe('valid');
      if (jsonStatus.kind !== 'valid') throw new Error('expected valid lifecycle metadata');
      expect(jsonStatus.metadata.slug).toBe('lifecycle-json-demo');
      expect(jsonStatus.metadata.state).toBe('planning');
      expect(jsonStatus.metadata.id).not.toBe(status.metadata.id);
      expect(await fs.readdir(changesDir)).not.toContain('.create.lock');

      const validCheck = await runCLI(
        ['change', 'validate', 'lifecycle-demo', '--strict', '--json'],
        { cwd: tempDir }
      );
      expect(validCheck.exitCode, getOutput(validCheck)).toBe(0);

      const brokenSpecPath = path.join(changeDir, 'specs', 'lifecycle-demo', 'spec.org');
      await fs.writeFile(
        brokenSpecPath,
        [
          '#+TITLE: Broken Spec',
          '',
          '* ADDED Requirements',
          '** Requirement: Missing scenario',
          'System SHALL fail validation.',
          '',
        ].join('\n'),
        'utf-8'
      );
      const invalidCheck = await runCLI(
        ['change', 'validate', 'lifecycle-demo', '--strict', '--json'],
        { cwd: tempDir }
      );
      expect(invalidCheck.exitCode).not.toBe(0);
      const invalidPayload = JSON.parse(invalidCheck.stdout) as {
        items: Array<{
          valid: boolean;
          issues: Array<{ path: string; line?: number; message: string }>;
        }>;
      };
      expect(invalidPayload.items[0].valid).toBe(false);
      expect(invalidPayload.items[0].issues.length).toBeGreaterThan(0);
      expect(invalidPayload.items[0].issues[0].path).toBe('lifecycle-demo/spec.org');
      expect(invalidPayload.items[0].issues[0].line).toBeGreaterThan(0);

      const afterStatus = readChangeLifecycleMetadata(changeDir);
      expect(afterStatus.kind).toBe('valid');
      if (afterStatus.kind === 'valid') {
        expect(afterStatus.metadata.id).toBe(status.metadata.id);
        expect(afterStatus.metadata.state).toBe('planning');
      }
    });

    it('rejects duplicate names, occupied slugs, path separators, and unknown schemas without side effects', async () => {
      const existingDir = path.join(changesDir, 'existing-meta-only');
      const existingMetaPath = path.join(existingDir, '.tspec.yaml');
      const existingMeta = [
        'schema: spec-driven-org',
        'id: 11111111-1111-4111-8111-111111111111',
        'slug: existing-meta-only',
        'state: planning',
        'created: 2026-12-26',
        '',
      ].join('\n');
      await fs.mkdir(existingDir, { recursive: true });
      await fs.writeFile(existingMetaPath, existingMeta, 'utf-8');

      const otherLiveDir = path.join(changesDir, 'other-active-dir');
      const otherLiveMetaPath = path.join(otherLiveDir, '.tspec.yaml');
      const otherLiveMeta = [
        'schema: spec-driven-org',
        'id: 22222222-2222-4222-8222-222222222222',
        'slug: taken-live-slug',
        'state: active',
        'created: 2026-12-26',
        '',
      ].join('\n');
      await fs.mkdir(otherLiveDir, { recursive: true });
      await fs.writeFile(otherLiveMetaPath, otherLiveMeta, 'utf-8');

      const archivedDir = path.join(changesDir, 'archive', '2026-12-26-taken-archived-slug');
      const archivedMetaPath = path.join(archivedDir, '.tspec.yaml');
      const archivedMeta = [
        'schema: spec-driven-org',
        'id: 33333333-3333-4333-8333-333333333333',
        'slug: taken-archived-slug',
        'state: completed',
        'created: 2026-12-26',
        '',
      ].join('\n');
      await fs.mkdir(archivedDir, { recursive: true });
      await fs.writeFile(archivedMetaPath, archivedMeta, 'utf-8');

      const before = (await fs.readdir(changesDir)).sort();

      const dupResult = await runCLI(
        ['change', 'new', 'existing-meta-only', '--clarified', '--json'],
        { cwd: tempDir }
      );
      expect(dupResult.exitCode).toBe(1);
      expect(JSON.parse(dupResult.stdout).status[0].message).toContain('already exists');

      const liveSlugResult = await runCLI(
        ['change', 'new', 'taken-live-slug', '--clarified', '--json'],
        { cwd: tempDir }
      );
      expect(liveSlugResult.exitCode).toBe(1);
      expect(JSON.parse(liveSlugResult.stdout).status[0].message).toContain(
        "Change slug 'taken-live-slug' is already in use"
      );

      const archivedSlugResult = await runCLI(
        ['change', 'new', 'taken-archived-slug', '--clarified', '--json'],
        { cwd: tempDir }
      );
      expect(archivedSlugResult.exitCode).toBe(1);
      expect(JSON.parse(archivedSlugResult.stdout).status[0].message).toContain(
        "Change slug 'taken-archived-slug' is already in use"
      );

      for (const badName of ['a/b', 'a\\b', '../escape']) {
        const badResult = await runCLI(
          ['change', 'new', badName, '--clarified', '--json'],
          { cwd: tempDir }
        );
        expect(badResult.exitCode, badName).toBe(1);
        expect(JSON.parse(badResult.stdout).change).toBeNull();
      }

      const unknownSchemaResult = await runCLI(
        ['change', 'new', 'bad-schema-change', '--clarified', '--schema', 'does-not-exist', '--json'],
        { cwd: tempDir }
      );
      expect(unknownSchemaResult.exitCode).toBe(1);
      expect(JSON.parse(unknownSchemaResult.stdout).status[0].message).toContain(
        "Schema 'does-not-exist' not found"
      );

      expect((await fs.readdir(changesDir)).sort()).toEqual(before);
      expect(await fs.readFile(existingMetaPath, 'utf-8')).toBe(existingMeta);
      expect(await fs.readFile(otherLiveMetaPath, 'utf-8')).toBe(otherLiveMeta);
      expect(await fs.readFile(archivedMetaPath, 'utf-8')).toBe(archivedMeta);
    });

    it('marks changes as skip_specs when their schema cannot generate specs', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'no-specs');
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: no-specs
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    description: Proposal
    template: proposal.md
    requires: []
  - id: tasks
    generates: tasks.md
    description: Tasks
    template: tasks.md
    requires: [proposal]
apply:
  requires: [tasks]
  tracks: tasks.md
`
      );
      await fs.writeFile(path.join(schemaDir, 'templates', 'proposal.md'), '# Proposal\n');
      await fs.writeFile(path.join(schemaDir, 'templates', 'tasks.md'), '# Tasks\n');
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        'schema: no-specs\n'
      );

      const result = await runCLI(['change', 'new', 'no-spec-change', '--clarified'], { cwd: tempDir });
      expect(result.exitCode).toBe(0);

      const metadata = await fs.readFile(
        path.join(changesDir, 'no-spec-change', '.tspec.yaml'),
        'utf-8'
      );
      expect(metadata).toContain('skip_specs: true');

      const validation = await runCLI(
        ['change', 'validate', 'no-spec-change'],
        { cwd: tempDir }
      );
      expect(validation.exitCode).toBe(0);
    });

    it('does not mark spec-producing schemas that use Windows separators', async () => {
      const schemaName = 'windows-specs';
      const generates = String.raw`specs\**\*.md`;
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', schemaName);
      await fs.mkdir(path.join(schemaDir, 'templates'), { recursive: true });
      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: ${schemaName}
version: 1
artifacts:
  - id: proposal
    generates: proposal.md
    description: Proposal
    template: proposal.md
    requires: []
  - id: specs
    generates: '${generates}'
    description: Specs
    template: spec.md
    requires: []
`
      );
      await fs.writeFile(path.join(schemaDir, 'templates', 'spec.md'), '# Spec\n');
      await fs.writeFile(path.join(schemaDir, 'templates', 'proposal.md'), '# Proposal\n');
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: ${schemaName}\n`
      );

      const changeName = `${schemaName}-change`;
      const result = await runCLI(['change', 'new', changeName, '--clarified'], { cwd: tempDir });
      expect(result.exitCode).toBe(0);

      const changeDir = path.join(changesDir, changeName);
      const metadata = await fs.readFile(path.join(changeDir, '.tspec.yaml'), 'utf-8');
      expect(metadata).not.toContain('skip_specs');

      const specDir = path.join(changeDir, 'specs', 'example');
      await fs.mkdir(specDir, { recursive: true });
      await fs.writeFile(
        path.join(specDir, 'spec.md'),
        `## ADDED Requirements
### Requirement: Example behavior
The system SHALL support the example behavior.

#### Scenario: Example succeeds
- **WHEN** the example runs
- **THEN** it succeeds
`
      );

      const shown = await runCLI(['change', 'show', changeName, '--artifacts', '--json'], {
        cwd: tempDir,
      });
      expect(shown.exitCode).toBe(0);
      expect(JSON.parse(shown.stdout).changes[0].artifacts[0].status).toBe('created');

      const validation = await runCLI(['change', 'validate', changeName], {
        cwd: tempDir,
      });
      expect(validation.exitCode).toBe(0);
    });

    it('rejects removed --initiative and --areas options without writing', async () => {
      for (const [name, flag, value] of [
        ['linked-change', '--initiative', 'billing-launch'],
        ['area-change', '--areas', 'api'],
      ] as const) {
        const result = await runCLI(['change', 'new', name, flag, value], { cwd: tempDir });
        expect(result.exitCode).toBe(1);
        expect(getOutput(result)).toContain(`unknown option '${flag}'`);
        await expect(fs.stat(path.join(changesDir, name))).rejects.toMatchObject({
          code: 'ENOENT',
        });
      }
    });

    it('keeps --goal as ordinary metadata without switching schema', async () => {
      const result = await runCLI(
        ['change', 'new', 'goal-change', '--goal', 'Improve billing', '--clarified'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);

      const metadata = await fs.readFile(
        path.join(changesDir, 'goal-change', '.tspec.yaml'),
        'utf-8'
      );
      expect(metadata).toContain('schema: spec-driven');
      expect(metadata).toContain('goal: Improve billing');
      expect(metadata).not.toContain('affected_areas');
      expect(metadata).not.toContain('initiative');
    });

    it('creates README.md when --description is provided', async () => {
      const result = await runCLI(
        ['change', 'new', 'described-feature', '--description', 'This is a test feature', '--clarified'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);

      const readmePath = path.join(changesDir, 'described-feature', 'README.md');
      const content = await fs.readFile(readmePath, 'utf-8');
      expect(content).toContain('described-feature');
      expect(content).toContain('This is a test feature');
    });

    it('errors for invalid change name with spaces', async () => {
      const result = await runCLI(['change', 'new', 'invalid name'], { cwd: tempDir });
      expect(result.exitCode).toBe(1);
      const output = getOutput(result);
      expect(output).toContain('Error');
    });

    it('errors for duplicate change name', async () => {
      await createTestChange('existing-change');

      const result = await runCLI(['change', 'new', 'existing-change', '--clarified'], { cwd: tempDir });
      expect(result.exitCode).toBe(1);
      const output = getOutput(result);
      expect(output).toContain('exists');
    });

    it('errors when name argument is missing', async () => {
      const result = await runCLI(['change', 'new'], { cwd: tempDir });
      expect(result.exitCode).toBe(1);
    });
  });

  describe('instructions apply command', () => {
    it('reads one apply detail by key and rejects the retired --full option', async () => {
      await createTestChange('apply-detail', ['proposal', 'design', 'specs', 'tasks']);

      const detailResult = await runCLI(
        ['change', 'show', 'apply-detail', '--artifact', 'apply', '--detail', 'progress', '--json'],
        { cwd: tempDir }
      );
      expect(detailResult.exitCode).toBe(0);
      expect(JSON.parse(detailResult.stdout)).toMatchObject({
        detail: { key: 'progress', value: { total: 1, complete: 0, remaining: 1 } },
      });

      const full = await runCLI(
        ['change', 'show', 'apply-detail', '--artifact', 'apply', '--full', '--json'],
        { cwd: tempDir }
      );
      expect(full.exitCode).toBe(1);
      expect(JSON.parse(full.stdout).status[0]).toMatchObject({
        code: 'unknown_option',
        message: "unknown option '--full'",
      });
    }, 60_000);

    it('shows apply instructions for spec-driven schema with tasks', async () => {
      await createTestChange('apply-change', ['proposal', 'design', 'specs', 'tasks']);

      const result = await runCLI(['change', 'show', 'apply-change', '--artifact', 'apply', '--json'], {
        cwd: tempDir,
      });
      expect(result.exitCode).toBe(0);
      expect(Object.keys(JSON.parse(result.stdout)).sort()).toEqual(['description', 'key']);
      expect(JSON.parse(result.stdout).key).toBe('apply');
      const applyDetail = await runCLI(['change', 'show', 'apply-change', '--artifact', 'apply', '--detail', 'state', '--json'], {
        cwd: tempDir,
      });
      expect(applyDetail.exitCode).toBe(0);
      expect(JSON.parse(applyDetail.stdout).schemaName).toBe('spec-driven');
    });

    it('shows blocked state when required artifacts are missing', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
context: Required blocked-state context
operations:
  apply:
    guidance:
      - Advisory blocked-state guidance
`
      );
      // Only create proposal - missing tasks (required by spec-driven apply block)
      await createTestChange('blocked-apply', ['proposal']);

      const result = await runCLI(['change', 'show', 'blocked-apply', '--artifact', 'apply', '--json'], {
        cwd: tempDir,
      });
      expect(result.exitCode).toBe(0);
      const blocked = JSON.parse(result.stdout);
      expect(Object.keys(blocked).sort()).toEqual(['description', 'key']);
      const blockedDetails = await detail('apply', ['state', 'missingArtifacts', 'context', 'operationGuidance'], 'blocked-apply');
      expect(blockedDetails.state).toBe('blocked');
      expect(blockedDetails.missingArtifacts).toEqual(['tasks']);
    });

    it('outputs JSON for apply instructions', async () => {
      await createTestChange('json-apply', ['proposal', 'design', 'specs', 'tasks']);

      const summary = await runCLI(
        ['change', 'show', 'json-apply', '--artifact', 'apply', '--json'],
        { cwd: tempDir }
      );
      expect(summary.exitCode).toBe(0);
      expect(summary.stderr).toBe('');
      const json = JSON.parse(summary.stdout);
      const expectedProposalPath = canonical(path.join(changesDir, 'json-apply', 'proposal.md'));
      const expectedSpecPath = canonical(path.join(changesDir, 'json-apply', 'specs', 'test-spec.md'));
      expect(Object.keys(json).sort()).toEqual(['description', 'key']);
      expect(json.key).toBe('apply');
      const applyDetail = await detail('apply', ['state', 'contextFiles'], 'json-apply');
      expect(applyDetail.state).toBe('ready');
      const contextFiles = applyDetail.contextFiles as Record<string, string[]>;
      expect(contextFiles.proposal).toEqual([expectedProposalPath]);
      expect(contextFiles.specs).toEqual([expectedSpecPath]);
    });

    it('returns current context and matching apply guidance as separate JSON fields', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
context: |
  Current project context
rules:
  specs:
    - Artifact-only rule
operations:
  apply:
    guidance:
      - Apply guidance
  archive:
    guidance:
      - Archive guidance
`
      );
      await createTestChange('apply-inputs', ['proposal', 'design', 'specs', 'tasks']);

      const values = await detail(
        'apply',
        ['context', 'operationGuidance', 'state', 'progress', 'tasks', 'contextFiles'],
        'apply-inputs'
      );
      const json = values;
      expect(json.context).toBe('Current project context\n');
      expect(json.operationGuidance).toEqual(['Apply guidance']);
      expect(JSON.stringify(json)).not.toContain('Archive guidance');
      expect(JSON.stringify(json)).not.toContain('Artifact-only rule');
      expect(json.state).toBe('ready');
      expect(json.progress).toEqual({ total: 1, complete: 0, remaining: 1 });
      expect(json.tasks).toEqual([
        {
          id: '1',
          description: 'Task 1',
          done: false,
          sourcePath: canonical(path.join(changesDir, 'apply-inputs', 'tasks.md')),
          line: 2,
        },
      ]);
      expect(json.contextFiles).toBeDefined();
    });

    it('renders required context and advisory apply guidance as distinct text sections', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
context: Project background
operations:
  apply:
    guidance:
      - Keep summaries concise
`
      );
      await createTestChange('apply-text-inputs', ['proposal', 'design', 'specs', 'tasks']);

      const values = await detail('apply', ['instruction', 'context', 'operationGuidance'], 'apply-text-inputs');
      expect(values.instruction).toContain('work through pending tasks');
      expect(values.context).toContain('Project background');
      expect(values.operationGuidance).toEqual(['Keep summaries concise']);
    });

    it('omits absent operation inputs without changing apply state behavior', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
rules:
  specs:
    - Artifact-only rule
`
      );
      await createTestChange('apply-no-inputs', ['proposal', 'design', 'specs', 'tasks']);

      const json = await detail('apply', ['state'], 'apply-no-inputs');
      const summary = JSON.parse((await runCLI(['change', 'show', 'apply-no-inputs', '--artifact', 'apply', '--json'], { cwd: tempDir })).stdout);
      expect(Object.keys(summary).sort()).toEqual(['description', 'key']);
      expect(json.context).toBeUndefined();
      expect(json.operationGuidance).toBeUndefined();
      expect(json.state).toBe('ready');
      expect(JSON.stringify(json)).not.toContain('Artifact-only rule');
    });

    it('reads a fresh apply config snapshot on every command invocation', async () => {
      const configPath = path.join(tempDir, 'tspec', 'config.yaml');
      await createTestChange('apply-fresh-inputs', ['proposal', 'design', 'specs', 'tasks']);
      await fs.writeFile(
        configPath,
        `schema: spec-driven
context: Initial context
operations:
  apply:
    guidance:
      - Initial guidance
`
      );

      const first = await detail('apply', ['context', 'operationGuidance'], 'apply-fresh-inputs');
      await fs.writeFile(
        configPath,
        `schema: spec-driven
context: Updated context
operations:
  apply:
    guidance:
      - Updated guidance
`
      );
      const second = await detail('apply', ['context', 'operationGuidance'], 'apply-fresh-inputs');

      expect(first).toMatchObject({
        context: 'Initial context',
        operationGuidance: ['Initial guidance'],
      });
      expect(second).toMatchObject({
        context: 'Updated context',
        operationGuidance: ['Updated guidance'],
      });
    });

    it('reads malformed operation config once and emits one warning per command', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
operations:
  apply:
    guidance: invalid
`
      );
      await createTestChange('apply-one-warning', ['proposal', 'design', 'specs', 'tasks']);

      const result = await runCLI(
        ['change', 'show', 'apply-one-warning', '--artifact', 'apply', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);
      const matches = result.stderr.match(
        /Guidance for operation 'apply' must be an array of strings/g
      );
      expect(matches).toHaveLength(1);
      expect(Object.keys(JSON.parse(result.stdout)).sort()).toEqual(['description', 'key']);
    });

    it('resolves single-star glob artifacts consistently between status and apply', async () => {
      const schemaDir = path.join(tempDir, 'tspec', 'schemas', 'glob-test');
      const templatesDir = path.join(schemaDir, 'templates');
      await fs.mkdir(templatesDir, { recursive: true });

      await fs.writeFile(
        path.join(schemaDir, 'schema.yaml'),
        `name: glob-test
version: 1
description: Test schema for single-star globs
artifacts:
  - id: specs
    generates: specs/*/spec.md
    description: Nested specs
    template: spec.md
    requires: []
apply:
  requires: [specs]
  instruction: Ready when specs exist.
`
      );
      await fs.writeFile(path.join(templatesDir, 'spec.md'), '# Spec\n');

      const changeDir = path.join(changesDir, 'single-star-glob');
      const specPath = path.join(changeDir, 'specs', 'single-star-glob', 'spec.md');
      await fs.mkdir(path.dirname(specPath), { recursive: true });
      await fs.writeFile(
        path.join(changeDir, '.tspec.yaml'),
        [
          'schema: glob-test',
          'id: 01950000-0000-7000-8000-000000000302',
          'slug: single-star-glob',
          'state: active',
          'created: "2026-01-01"',
          '',
        ].join('\n')
      );
      await fs.writeFile(specPath, '# Nested spec\n');

      const showResult = await runCLI(['change', 'show', 'single-star-glob', '--artifacts', '--json'], {
        cwd: tempDir,
      });
      expect(showResult.exitCode).toBe(0);
      const showJson = JSON.parse(showResult.stdout);
      expect(showJson.changes[0].artifacts).toEqual([
        expect.objectContaining({
          id: 'specs',
          status: 'created',
        }),
      ]);

      const applyResult = await runCLI(
        ['change', 'show', 'single-star-glob', '--artifact', 'apply', '--json'],
        { cwd: tempDir }
      );
      expect(applyResult.exitCode).toBe(0);
      const applyJson = JSON.parse(applyResult.stdout);
      const resolvedSpecPath = canonical(specPath);
      expect(Object.keys(applyJson).sort()).toEqual(['description', 'key']);
      const applyDetail = await detail('apply', ['state', 'contextFiles'], 'single-star-glob');
      expect(applyDetail.state).toBe('ready');
      expect(applyDetail.contextFiles).toEqual({
        specs: [resolvedSpecPath],
      });
    });

    it('shows schema instruction from apply block', async () => {
      await createTestChange('instr-apply', ['proposal', 'design', 'specs', 'tasks']);

      const result = await runCLI(['change', 'show', 'instr-apply', '--artifact', 'apply', '--detail', 'instruction'], {
        cwd: tempDir,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('work through pending tasks');
    });

    it('shows all_done state when all tasks are complete', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
context: Required all-done context
operations:
  apply:
    guidance:
      - Advisory all-done guidance
`
      );
      const changeDir = await createTestChange('done-apply', [
        'proposal',
        'design',
        'specs',
        'tasks',
      ]);
      // Overwrite tasks with all completed
      await fs.writeFile(
        path.join(changeDir, 'tasks.md'),
        '## Tasks\n- [x] Task 1\n- [x] Task 2'
      );

      const result = await runCLI(['change', 'show', 'done-apply', '--artifact', 'apply', '--detail', 'instruction'], {
        cwd: tempDir,
      });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('All tracked tasks are complete');
      expect(result.stdout).toContain('as appropriate before archiving');
      expect(result.stdout).not.toContain('ready to be archived');

      const json = await detail('apply', ['state', 'progress', 'instruction'], 'done-apply');
      expect(json.state).toBe('all_done');
      expect(json.progress).toEqual({ total: 2, complete: 2, remaining: 0 });
      expect(json.instruction).toContain('All tracked tasks are complete');
    });

    it('uses spec-driven schema apply configuration', async () => {
      // Create a spec-driven style change with all artifacts
      await createTestChange('apply-schema-test', ['proposal', 'design', 'specs', 'tasks']);

      const result = await runCLI(
        ['change', 'show', 'apply-schema-test', '--artifact', 'apply', '--schema', 'spec-driven', '--detail', 'state', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).schemaName).toBe('spec-driven');
    });

    it('spec-driven schema uses apply block configuration', async () => {
      // Verify that spec-driven schema uses its apply block (requires: [tasks])
      await createTestChange('apply-config-test', ['proposal', 'design', 'specs', 'tasks']);

      const result = await runCLI(
        ['change', 'show', 'apply-config-test', '--artifact', 'apply', '--detail', 'state', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);

      const json = JSON.parse(result.stdout);
      expect(json.schemaName).toBe('spec-driven');
      expect(json.detail.value).toBe('ready');
    });

    it('fallback: requires all artifacts when schema has no apply block', async () => {
      // Create a minimal schema without an apply block in user schemas dir
      const userDataDir = path.join(tempDir, 'user-data');
      const noApplySchemaDir = path.join(userDataDir, 'tspec', 'schemas', 'no-apply');
      const templatesDir = path.join(noApplySchemaDir, 'templates');
      await fs.mkdir(templatesDir, { recursive: true });

      // Minimal schema with 2 artifacts, no apply block
      const schemaContent = `
name: no-apply
version: 1
description: Test schema without apply block
artifacts:
  - id: first
    generates: first.md
    description: First artifact
    template: first.md
    requires: []
  - id: second
    generates: second.md
    description: Second artifact
    template: second.md
    requires: [first]
`;
      await fs.writeFile(path.join(noApplySchemaDir, 'schema.yaml'), schemaContent);
      await fs.writeFile(path.join(templatesDir, 'first.md'), '# First\n');
      await fs.writeFile(path.join(templatesDir, 'second.md'), '# Second\n');

      // Create a change with only the first artifact (missing second)
      const changeDir = path.join(changesDir, 'no-apply-test');
      await fs.mkdir(changeDir, { recursive: true });
      await fs.writeFile(path.join(changeDir, 'first.md'), '# First artifact content');

      // Run with XDG_DATA_HOME pointing to our temp user data dir
      const result = await runCLI(
        ['change', 'show', 'no-apply-test', '--artifact', 'apply', '--schema', 'no-apply', '--detail', 'state', '--json'],
        {
          cwd: tempDir,
          env: { XDG_DATA_HOME: userDataDir },
        }
      );
      expect(result.exitCode).toBe(0);

      const json = JSON.parse(result.stdout);
      expect(json.schemaName).toBe('no-apply');
      expect(json.detail.value).toBe('blocked');
      expect((await detail(
        'apply',
        ['missingArtifacts'],
        'no-apply-test',
        ['--schema', 'no-apply'],
        { XDG_DATA_HOME: userDataDir }
      )).missingArtifacts).toContain('second');
    });

    it('fallback: ready when all artifacts exist for schema without apply block', async () => {
      // Create a minimal schema without an apply block
      const userDataDir = path.join(tempDir, 'user-data-2');
      const noApplySchemaDir = path.join(userDataDir, 'tspec', 'schemas', 'no-apply-full');
      const templatesDir = path.join(noApplySchemaDir, 'templates');
      await fs.mkdir(templatesDir, { recursive: true });

      const schemaContent = `
name: no-apply-full
version: 1
description: Test schema without apply block
artifacts:
  - id: only
    generates: only.md
    description: Only artifact
    template: only.md
    requires: []
`;
      await fs.writeFile(path.join(noApplySchemaDir, 'schema.yaml'), schemaContent);
      await fs.writeFile(path.join(templatesDir, 'only.md'), '# Only\n');

      // Create a change with the artifact present
      const changeDir = path.join(changesDir, 'no-apply-full-test');
      await fs.mkdir(changeDir, { recursive: true });
      await fs.writeFile(path.join(changeDir, 'only.md'), '# Content');

      const result = await runCLI(
        ['change', 'show', 'no-apply-full-test', '--artifact', 'apply', '--schema', 'no-apply-full', '--detail', 'state', '--json'],
        {
          cwd: tempDir,
          env: { XDG_DATA_HOME: userDataDir },
        }
      );
      expect(result.exitCode).toBe(0);

      const json = JSON.parse(result.stdout);
      // All artifacts exist, should be ready with default instruction
      expect(json.schemaName).toBe('no-apply-full');
      expect(json.detail.value).toBe('ready');
      expect(
        (await detail(
          'apply',
          ['instruction'],
          'no-apply-full-test',
          ['--schema', 'no-apply-full'],
          { XDG_DATA_HOME: userDataDir }
        )).instruction
      ).toContain('All required artifacts complete');
    });

    it('returns slim one-line description on default apply and exposes roleContract via --detail', async () => {
      await createOrgChange('role-apply-change');

      const text = await runCLI(['change', 'show', 'role-apply-change', '--artifact', 'apply'], {
        cwd: tempDir,
      });
      expect(text.exitCode, getOutput(text)).toBe(0);
      expect(text.stdout.trim().split('\n')).toHaveLength(1);
      expect(text.stdout).not.toContain('### Role Contract (solo)');
      const roleContract = (await detail('apply', ['roleContract'], 'role-apply-change')).roleContract;
      expect(roleContract).toContain('Read supporting code as context and write only the implementation inside the task scope.');
      expect(roleContract).toContain('Never accept or reject your own implementation.');
    const instruction = (await detail('apply', ['instruction'], 'role-apply-change')).instruction;
    expect(instruction).toContain('tspec instruction apply --content');
    expect(instruction).toContain('tspec instruction tasks.acceptance --content');
    const applyPage = await instructionPage('apply');
    expect(applyPage).toContain('tspec task submit');
    const acceptancePage = await instructionPage('tasks.acceptance');
    expect(acceptancePage).toContain('tspec task accept');
      expect(text.stdout).not.toContain('<syntax_hint>');
      expect(String(roleContract)).toContain('Never accept or reject your own implementation.');
    });

    it('outputs role and roleContract in apply JSON', async () => {
      await createOrgChange('role-apply-json');

      const result = await runCLI(
        ['change', 'show', 'role-apply-json', '--artifact', 'apply', '--detail', 'roleContract', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode, getOutput(result)).toBe(0);
      const json = JSON.parse(result.stdout);
      const contractLines = (json.detail.value as string).split('\n').filter(Boolean);
      expect(contractLines.length).toBeGreaterThanOrEqual(5);
      expect(contractLines.length).toBeLessThanOrEqual(10);
      expect(json).not.toHaveProperty('syntaxHint');
    });

    it('keeps default short hints, reads single details by key, rejects unknown keys, and preserves roleContract and pendingDecision inline', async () => {
      await createOrgChange('instr-guidance-contract');

      const artifactDefault = await runCLI(
        ['change', 'show', 'instr-guidance-contract', '--artifact', 'design', '--json'],
        { cwd: tempDir }
      );
      expect(artifactDefault.exitCode, getOutput(artifactDefault)).toBe(0);
      const artifactJson = JSON.parse(artifactDefault.stdout);
      expect(artifactJson.changes[0].artifacts[0]).toMatchObject({ id: 'design' });

      const singleDetail = await runCLI(
        ['change', 'show', 'instr-guidance-contract', '--artifact', 'design', '--detail', 'instruction', '--json'],
        { cwd: tempDir }
      );
      expect(singleDetail.exitCode, getOutput(singleDetail)).toBe(0);
      const singleDetailJson = JSON.parse(singleDetail.stdout);
      expect(singleDetailJson.detail.key).toBe('instruction');
      expect(typeof singleDetailJson.detail.value).toBe('string');
      expect(singleDetailJson.detail.value.length).toBeGreaterThan(0);
      for (const expandedKey of ['template', 'context', 'rules', 'syntaxHint']) {
        expect(singleDetailJson).not.toHaveProperty(expandedKey);
      }

      const unknownDetail = await runCLI(
        ['change', 'show', 'instr-guidance-contract', '--artifact', 'design', '--detail', 'noSuchKey', '--json'],
        { cwd: tempDir }
      );
      expect(unknownDetail.exitCode).toBe(1);
      expect(getOutput(unknownDetail)).toContain("Unknown artifact detail key 'noSuchKey'");
      expect(getOutput(unknownDetail)).toContain('Available keys:');

      const applyWithRole = await runCLI(
        ['change', 'show', 'instr-guidance-contract', '--artifact', 'apply', '--role', 'executor', '--detail', 'roleContract', '--json'],
        { cwd: tempDir }
      );
      expect(applyWithRole.exitCode, getOutput(applyWithRole)).toBe(0);
      const applyJson = JSON.parse(applyWithRole.stdout);
      expect(applyJson.detail.key).toBe('roleContract');
      expect(applyJson.detail.value).toContain(
        'Never run tspec task accept, reject, abort, reopen, or evidence; an independent acceptance role records the verdict.'
      );
      expect(applyJson).not.toHaveProperty('instruction');
      expect(applyJson).not.toHaveProperty('contextFiles');

      const suspend = await runCLI(
        [
          'decide',
          '--pending',
          '--change',
          'instr-guidance-contract',
          '--question',
          'Which boundary owns permission checks?',
          '--reason',
          'awaiting owner confirmation',
          '--resume-state',
          'Executing',
          '--option',
          'torcho-core:torcho-core owns permission checks',
          '--option',
          'trusted-channel:External trusted channel owns permission checks',
          '--json',
        ],
        { cwd: tempDir }
      );
      expect(suspend.exitCode, getOutput(suspend)).toBe(0);

      for (const surface of ['design', 'apply', 'archive']) {
        const suspended = await runCLI(
          [
            'change', 'show', 'instr-guidance-contract', '--artifact', surface,
            ...(surface === 'design' ? ['--detail', 'instruction'] : []),
            '--json',
          ],
          { cwd: tempDir }
        );
        expect(suspended.exitCode, `${surface}: ${getOutput(suspended)}`).toBe(0);
        const suspendedJson = JSON.parse(suspended.stdout);
        expect(suspendedJson.suspended, surface).toBe(true);
        expect(suspendedJson.pendingDecision, surface).toMatchObject({
          question: 'Which boundary owns permission checks?',
          options: [
            { slug: 'torcho-core', summary: 'torcho-core owns permission checks' },
            { slug: 'trusted-channel', summary: 'External trusted channel owns permission checks' },
          ],
        });
        expect(typeof suspendedJson.next, surface).toBe('string');
      }
    }, 60_000);
  });

  describe('instructions archive command', () => {
    it('reads one archive detail by key and rejects the retired --full option', async () => {
      await createTestChange('archive-detail');

      const detailResult = await runCLI(
        ['change', 'show', 'archive-detail', '--artifact', 'archive', '--json'],
        { cwd: tempDir }
      );
      expect(detailResult.exitCode).toBe(0);
      expect(Object.keys(JSON.parse(detailResult.stdout)).sort()).toEqual(['description', 'key']);
      expect(JSON.parse(detailResult.stdout).key).toBe('archive');

      const full = await runCLI(
        ['change', 'show', 'archive-detail', '--artifact', 'archive', '--full', '--json'],
        { cwd: tempDir }
      );
      expect(full.exitCode).toBe(1);
      expect(JSON.parse(full.stdout).status[0]).toMatchObject({
        code: 'unknown_option',
        message: "unknown option '--full'",
      });
    }, 60_000);

    it('returns current archive context, guidance, and the root envelope in JSON', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
context: Archive project context
rules:
  specs:
    - Artifact-only rule
operations:
  apply:
    guidance:
      - Apply guidance
  archive:
    guidance:
      - Archive guidance
`
      );
      await createTestChange('archive-inputs', ['proposal', 'design', 'specs', 'tasks']);

      const result = await runCLI(
        ['change', 'show', 'archive-inputs', '--artifact', 'archive', '--json'],
        { cwd: tempDir }
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      const archive = await detail('archive', ['context', 'next', 'operationGuidance'], 'archive-inputs');
      expect(archive).toEqual({
        context: 'Archive project context',
        next: 'All planning artifacts are complete. Run tspec change show "archive-inputs" --artifacts --json to inspect implementation progress.',
        operationGuidance: ['Archive guidance'],
      });
      expect(result.stdout).not.toContain('Apply guidance');
      expect(result.stdout).not.toContain('Artifact-only rule');
      expect(result.stdout).not.toContain('Perform the archive');
    });

    it('renders required context and advisory archive guidance as separate text sections', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        `schema: spec-driven
context: Archive background
operations:
  archive:
    guidance:
      - Summarize the outcome
`
      );
      await createTestChange('archive-text-inputs');

      const values = await detail('archive', ['context', 'operationGuidance'], 'archive-text-inputs');
      expect(String(values.context).trim()).toBe('Archive background');
      expect(values.operationGuidance).toEqual(['Summarize the outcome']);
    });

    it('succeeds with valid empty inputs and omits optional JSON fields', async () => {
      await fs.writeFile(
        path.join(tempDir, 'tspec', 'config.yaml'),
        'schema: spec-driven\n'
      );
      await createTestChange('archive-no-inputs');

      const jsonResult = await runCLI(
        ['change', 'show', 'archive-no-inputs', '--artifact', 'archive', '--json'],
        { cwd: tempDir }
      );
      const textResult = await runCLI(
        ['change', 'show', 'archive-no-inputs', '--artifact', 'archive'],
        { cwd: tempDir }
      );

      expect(jsonResult.exitCode).toBe(0);
      const json = JSON.parse(jsonResult.stdout);
      expect(Object.keys(json).sort()).toEqual(['description', 'key']);
      expect(json.key).toBe('archive');
      expect(textResult.stdout.trim().split('\n')).toHaveLength(1);
      expect(textResult.stdout).not.toContain('--detail <key>');
    });

    it('requires a change and rejects changes outside the selected root', async () => {
      await createTestChange('available-change');

      const invalid = await runCLI(
        ['change', 'show', 'missing-change', '--artifact', 'archive', '--json'],
        { cwd: tempDir }
      );

      expect(invalid.exitCode).toBe(1);
      expect(JSON.parse(invalid.stdout).status[0].message).toContain(
        "Change 'missing-change' not found"
      );
    });

    it('reads fresh archive inputs without mutating specs or the change', async () => {
      const configPath = path.join(tempDir, 'tspec', 'config.yaml');
      const changeDir = await createTestChange('archive-read-only', [
        'proposal',
        'design',
        'specs',
        'tasks',
      ]);
      const proposalPath = path.join(changeDir, 'proposal.md');
      const proposalBefore = await fs.readFile(proposalPath, 'utf-8');
      await fs.writeFile(
        configPath,
        `schema: spec-driven
context: First archive context
operations:
  archive:
    guidance:
      - First archive guidance
`
      );

      const first = await detail('archive', ['context', 'operationGuidance'], 'archive-read-only');
      await fs.writeFile(
        configPath,
        `schema: spec-driven
context: Second archive context
operations:
  archive:
    guidance:
      - Second archive guidance
`
      );
      const second = await detail('archive', ['context', 'operationGuidance'], 'archive-read-only');

      expect(first).toMatchObject({
        context: 'First archive context',
        operationGuidance: ['First archive guidance'],
      });
      expect(second).toMatchObject({
        context: 'Second archive context',
        operationGuidance: ['Second archive guidance'],
      });
      expect(await fs.readFile(proposalPath, 'utf-8')).toBe(proposalBefore);
      expect(await fs.readdir(path.join(changeDir, 'specs'))).toEqual(['test-spec.md']);
      expect(
        await fs.readdir(path.join(tempDir, 'tspec', 'changes'))
      ).toContain('archive-read-only');
      expect(
        await fs
          .stat(path.join(tempDir, 'tspec', 'specs'))
          .then(() => true)
          .catch(() => false)
      ).toBe(false);
    });
  });

  describe('help text', () => {
    it('rejects retired top-level status command help', async () => {
      const result = await runCLI(['status', '--help']);
      expect(result.exitCode).toBe(1);
      expect(result.stderr + result.stdout).toContain("unknown command 'status");
    });

    it('instructions command help shows description', async () => {
      const result = await runCLI(['instruction', '--help']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Read a semantic instruction page or list registered instruction IDs');
    });

    it('schema templates command help shows description', async () => {
      const result = await runCLI(['schema', 'templates', '--help']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Show resolved template paths');
    });

    it('change group help shows creation and common subcommands', async () => {
      const result = await runCLI(['change', '--help']);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Create and manage torcho-spec changes');
      for (const subcommand of ['new', 'list', 'show', 'quick', 'validate']) {
        expect(result.stdout, subcommand).toMatch(new RegExp(`^  ${subcommand}\\s`, 'm'));
      }
    });

    it('change new help lists parameters and root-scoped option', async () => {
      const result = await runCLI(['change', 'new', '--help']);
      expect(result.exitCode).toBe(0);
      for (const option of ['--description', '--goal', '--schema', '--artifacts', '--clarified', '--json', '--store', '-C, --cwd']) {
        expect(result.stdout).toContain(option);
      }
    });

    it('rejects the removed top-level new group without creating files', async () => {
      const before = await fs.readdir(tempDir);
      for (const args of [
        ['new', 'change', 'should-not-exist'],
        ['new', '--help'],
      ]) {
        const result = await runCLI(args, { cwd: tempDir });
        expect(result.exitCode, args.join(' ')).not.toBe(0);
        expect(getOutput(result), args.join(' ')).toContain("unknown command 'new'");
        expect(result.stdout, args.join(' ')).not.toContain('Usage:');
        expect(await fs.readdir(tempDir), args.join(' ')).toEqual(before);
      }
      await expect(fs.stat(path.join(changesDir, 'should-not-exist'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });
  });

  describe('project config integration', () => {
    describe('new change uses config schema', () => {
      it('creates change with schema from project config', async () => {
        // Create project config with spec-driven schema
        // Note: changesDir is already at tempDir/openspec/changes (created in beforeEach)
        await fs.writeFile(
          path.join(tempDir, 'tspec', 'config.yaml'),
          'schema: spec-driven\n'
        );

        // Create a new change without specifying schema
        const result = await runCLI(['change', 'new', 'test-change', '--clarified'], { cwd: tempDir, timeoutMs: 30000 });
        expect(result.exitCode).toBe(0);

        // Verify the change was created with spec-driven schema
        const metadataPath = path.join(changesDir, 'test-change', '.tspec.yaml');
        const metadata = await fs.readFile(metadataPath, 'utf-8');
        expect(metadata).toContain('schema: spec-driven');
      }, 60000);

      it('CLI schema overrides config schema', async () => {
        // Create project config with spec-driven schema
        // Note: openspec directory already exists (from changesDir creation in beforeEach)
        await fs.writeFile(
          path.join(tempDir, 'tspec', 'config.yaml'),
          'schema: spec-driven\n'
        );

        // Create change with explicit schema
        const result = await runCLI(
          ['change', 'new', 'override-test', '--schema', 'spec-driven', '--clarified'],
          { cwd: tempDir, timeoutMs: 30000 }
        );
        expect(result.exitCode).toBe(0);

        // Verify the change uses the CLI-specified schema
        const metadataPath = path.join(changesDir, 'override-test', '.tspec.yaml');
        const metadata = await fs.readFile(metadataPath, 'utf-8');
        expect(metadata).toContain('schema: spec-driven');
      }, 60000);
    });

    describe('instructions command with config', () => {
      it('injects context and rules from config into instructions', async () => {
        // Create project config with context and rules
        // Note: openspec directory already exists (from changesDir creation in beforeEach)
        await fs.writeFile(
          path.join(tempDir, 'tspec', 'config.yaml'),
          `schema: spec-driven
context: |
  Tech stack: TypeScript, React
  API style: RESTful
rules:
  proposal:
    - Include rollback plan
    - Identify affected teams
`
        );

        // Create a test change
        await createTestChange('config-test');

        // Get instructions for proposal
        const result = await runCLI(
          ['change', 'show', 'config-test', '--artifact', 'proposal', '--json'],
          { cwd: tempDir, timeoutMs: 30000 }
        );
        expect(result.exitCode).toBe(0);

        const values = await detail('proposal', ['context', 'rules'], 'config-test');
        expect(values.context).toContain('Tech stack: TypeScript, React');
        expect(values.context).toContain('API style: RESTful');
        expect(values.rules).toContain('Include rollback plan');
        expect(values.rules).toContain('Identify affected teams');
      }, 60000);

      it('does not inject rules for non-matching artifact', async () => {
        // Create project config with rules only for proposal
        // Note: openspec directory already exists (from changesDir creation in beforeEach)
        await fs.writeFile(
          path.join(tempDir, 'tspec', 'config.yaml'),
          `schema: spec-driven
rules:
  proposal:
    - Include rollback plan
`
        );

        // Create a test change
        await createTestChange('non-matching-test');

        // Get instructions for design (not proposal)
        const result = await detail('design', ['instruction'], 'non-matching-test');
        expect(JSON.stringify(result)).not.toContain('Include rollback plan');
      }, 60000);
    });

    describe('backwards compatibility', () => {
      it('existing changes work without config file', async () => {
        // Create change without any config file
        await createTestChange('no-config-change', ['proposal']);

        // change show --artifacts should work without config file
        const showResult = await runCLI(
          ['change', 'show', 'no-config-change', '--artifacts'],
          { cwd: tempDir, timeoutMs: 30000 }
        );
        expect(showResult.exitCode).toBe(0);
        expect(showResult.stdout).toContain('ARTIFACT');
        expect(showResult.stdout).toContain('proposal');

        // Instructions command should work
        const instrResult = await runCLI(
          ['change', 'show', 'no-config-change', '--artifact', 'design', '--detail', 'instruction', '--json'],
          { cwd: tempDir, timeoutMs: 30000 }
        );
        expect(instrResult.exitCode).toBe(0);
        expect(JSON.parse(instrResult.stdout).detail.key).toBe('instruction');
      }, 60000);

      it('changes with metadata work without config file', async () => {
        // Create change with explicit schema in metadata
        const changeDir = await createTestChange('metadata-only-change');
        await fs.writeFile(
          path.join(changeDir, '.tspec.yaml'),
          [
            'schema: spec-driven',
            'id: 01950000-0000-7000-8000-000000000303',
            'slug: metadata-only-change',
            'state: active',
            'created: "2025-01-05"',
            '',
          ].join('\n')
        );

        // change show --artifacts should use schema from metadata
        const result = await runCLI(
          ['change', 'show', 'metadata-only-change', '--artifacts'],
          { cwd: tempDir, timeoutMs: 30000 }
        );
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toContain('ARTIFACT');
        expect(result.stdout).toContain('proposal');
      }, 60000);
    });

    describe('config changes reflected immediately', () => {
      it('config changes are reflected without restart', async () => {
        // Create initial config
        // Note: openspec directory already exists (from changesDir creation in beforeEach)
        await fs.writeFile(
          path.join(tempDir, 'tspec', 'config.yaml'),
          `schema: spec-driven
context: Initial context
`
        );

        // Create a test change
        await createTestChange('immediate-test');

        // Get instructions - should have initial context
        const result1 = await detail('proposal', ['context'], 'immediate-test');
        expect(result1.context).toContain('Initial context');

        // Update config
        await fs.writeFile(
          path.join(tempDir, 'tspec', 'config.yaml'),
          `schema: spec-driven
context: Updated context
`
        );

        // Get instructions again - should have updated context
        const result2 = await detail('proposal', ['context'], 'immediate-test');
        expect(result2.context).toContain('Updated context');
        expect(result2.context).not.toContain('Initial context');
      }, 60000);
    });
  });
});
