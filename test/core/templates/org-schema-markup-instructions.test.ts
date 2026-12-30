import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseSchema } from '../../../src/core/artifact-graph/schema.js';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCHEMA_DIR = path.join(REPO_ROOT, 'schemas', 'spec-driven-org');
const SCHEMA_PATH = path.join(SCHEMA_DIR, 'schema.yaml');
const INSTRUCTIONS_DIR = path.join(REPO_ROOT, 'instructions');

const ORG_SYNTAX_CLAUSE =
  'Org syntax only: this change .org document MUST use Org syntax (Org headings, :PROPERTIES: drawers, - lists, ~code~, #+BEGIN_SRC blocks, | tables); never use Markdown syntax (# headings, backtick fences, or Markdown checkboxes).';

const ARTIFACT_IDS = ['proposal', 'specs', 'design', 'tasks'] as const;
const TEMPLATE_FILES = ['proposal.org', 'design.org', 'spec.org', 'tasks.org'] as const;

function readInstruction(relativePath: string): string {
  return fs.readFileSync(path.join(INSTRUCTIONS_DIR, relativePath), 'utf-8');
}

describe('spec-driven-org markup instructions', () => {
  const schema = parseSchema(fs.readFileSync(SCHEMA_PATH, 'utf-8'));

  it('puts the same Org syntax clause at the start of all four artifact instructions and apply', () => {
    const instructions = new Map<string, string>();

    for (const id of ARTIFACT_IDS) {
      const artifact = schema.artifacts.find(candidate => candidate.id === id);
      expect(artifact, `missing artifact ${id}`).toBeDefined();
      instructions.set(id, artifact?.instruction ?? '');
    }

    instructions.set('apply', schema.apply?.instruction ?? '');

    for (const [id, instruction] of instructions) {
      expect(instruction, `${id} instruction is empty`).not.toBe('');
      expect(instruction.trimStart(), `${id} instruction is missing the Org syntax clause`).toMatch(
        new RegExp(`^${ORG_SYNTAX_CLAUSE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
      );
    }
  });

  it('routes the tasks instruction to pages that document create, identity, evidence, and preview contracts', () => {
    const tasks = schema.artifacts.find(candidate => candidate.id === 'tasks');
    const instruction = tasks?.instruction ?? '';
    for (const key of [
      'tspec instruction tasks --content',
      'tspec instruction tasks.properties --content',
      'tspec instruction tasks.workflow-v1 --content',
      'tspec instruction tasks.authoring --content',
      'tspec instruction tasks.acceptance --content',
    ]) {
      expect(instruction, `tasks router missing ${key}`).toContain(key);
    }
    const authoring = readInstruction('tasks/authoring.md');
    const tasksPage = readInstruction('tasks.md');
    for (const fragment of [
      '--title "<text>"',
      '--description',
      '--criteria',
      '--id <position>',
      '--before',
      '--after',
      'id:<orgId>',
      '--preview --json',
      'previewHash',
      '--preview-hash <hash> --json',
      '--body` belongs to `tspec task evidence`',
      'details.orgId',
      'tspec task tree --identity-ids --change <name> --json',
      'requires no preview',
    ]) {
      expect(authoring, `tasks.authoring page missing ${fragment}`).toContain(fragment);
    }
    expect(tasksPage).toContain('`tspec task evidence` refuses a task without them');
  });

  it('does not use ASCII backticks in any instruction', () => {
    const instructions: Array<[string, string]> = [
      ...schema.artifacts.map(
        (artifact): [string, string] => [artifact.id, artifact.instruction ?? '']
      ),
      ['apply', schema.apply?.instruction ?? ''],
    ];

    for (const [id, instruction] of instructions) {
      expect(instruction, `${id} instruction contains an ASCII backtick`).not.toContain('`');
    }
  });

  it('keeps structural preview safety without requiring approval before splits', () => {
    const routers = [
      schema.artifacts.find(candidate => candidate.id === 'tasks')?.instruction ?? '',
      schema.apply?.instruction ?? '',
    ];
    expect(routers[0]).toContain('tspec instruction tasks.authoring --content');
    expect(routers[1]).toContain('tspec instruction apply --content');
    const pages = [
      readInstruction('tasks/authoring.md'),
      readInstruction('apply.md'),
    ];
    const splitLines = pages.flatMap(instruction =>
      instruction
        .split('\n')
        .filter(line => /split/.test(line) && /--preview|previewing/i.test(line))
    );

    expect(splitLines).toHaveLength(2);
    for (const line of splitLines) {
      expect(line).toContain('--preview');
      expect(line).toContain('--preview-hash');
      expect(line).not.toMatch(/approv|confirm/i);
    }
  });

  it('routes task start through next --start and keeps graph optional in apply instructions', () => {
    const apply = schema.apply?.instruction ?? '';
    expect(apply).toContain('tspec instruction apply --content');
    expect(apply).toContain('Start or advance the current task with ~tspec task next --start --change <name> --json --role <role>~');
    expect(apply).toContain('View runnable tasks and parallel waves with ~tspec task next --runnable --waves --change <name> --json~');
    const applyPage = readInstruction('apply.md');
    expect(applyPage).toContain('Use `tspec graph` only to view or explain the overall dependency graph, show relationships to the user, or diagnose dependencies, cycles, or orphans; it is not a pre-start step.');
    expect(apply).not.toContain('full graph');
  });

  it('documents inserting unforeseen tasks with role boundaries', () => {
    const pages = [
      readInstruction('tasks.md'),
      readInstruction('apply.md'),
    ];
    const insertLines = pages.flatMap(instruction =>
      instruction.split('\n').filter(line => /unforeseen work/i.test(line))
    );

    expect(insertLines).toHaveLength(2);
    for (const line of insertLines) {
      expect(line).toContain('Insert new tasks');
      expect(line).toContain('clear acceptance criteria and dependencies');
      expect(line).toContain('solo or planner');
      expect(line).toContain('executor and verifier report them');
    }
  });

  it('gives each template an Org syntax requirement and span example without ASCII backticks', () => {
    for (const file of TEMPLATE_FILES) {
      const content = fs.readFileSync(path.join(SCHEMA_DIR, 'templates', file), 'utf-8');
      expect(content, `${file} has no ~...~ example`).toMatch(/~[^~\n]+~/);
      expect(content, `${file} contains an ASCII backtick`).not.toContain('`');
      expect(content, `${file} does not require Org syntax`).toContain('Org syntax only');
      expect(content, `${file} does not prohibit Markdown syntax`).toContain(
        'never Markdown syntax'
      );
    }
  });
});
