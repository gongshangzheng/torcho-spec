import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = fs.readFileSync(
  path.join(REPO_ROOT, 'docs-lab', 'reference', 'cli.md'),
  'utf-8'
);
const SKILLS = fs.readFileSync(
  path.join(REPO_ROOT, 'docs-lab', 'reference', 'skills.md'),
  'utf-8'
);
const APPLY_SKILL_SOURCE = fs.readFileSync(
  path.join(REPO_ROOT, 'src', 'core', 'templates', 'workflows', 'apply-change.ts'),
  'utf-8'
);
const APPLY_INSTRUCTIONS = CLI.split('## tspec instructions')[1].split(
  '## tspec templates'
)[0];

describe('apply documentation', () => {
  it('documents every task source-location field in the CLI contract', () => {
    const taskFields = ['`id`', '`description`', '`done`', '`sourcePath`', '`line`'];

    for (const field of taskFields) {
      expect(APPLY_INSTRUCTIONS).toContain(field);
    }

    expect(APPLY_INSTRUCTIONS).toContain('absolute path to the tracked file');
    expect(APPLY_INSTRUCTIONS).toContain("checkbox's one-based line number");
  });

  it('aligns skills reference with single-skill tspec and keeps sourcePath/line tracking in apply workflow', () => {
    expect(SKILLS).toContain('## tspec');
    expect(SKILLS).toContain('single workflow entry point');
    expect(SKILLS).not.toContain('## openspec-apply-change');
    expect(SKILLS).not.toContain('## openspec-update-change');
    expect(APPLY_SKILL_SOURCE).toContain('returned \\`sourcePath\\` and \\`line\\`');
    expect(APPLY_SKILL_SOURCE).toContain('Mark the task complete at its returned \\`sourcePath\\` and \\`line\\`');
    expect(APPLY_SKILL_SOURCE).not.toContain('touches only the tasks file');
  });
});
