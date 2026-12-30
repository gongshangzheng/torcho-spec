import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Validator } from '../../../src/core/validation/validator.js';
import { VALIDATION_MESSAGES } from '../../../src/core/validation/constants.js';

describe('Org-specific validation guidance', () => {
  let tempDir: string;
  let changeDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'org-guidance-'));
    changeDir = path.join(tempDir, 'change');
    await fs.mkdir(changeDir, { recursive: true });
    await fs.writeFile(path.join(changeDir, '.tspec.yaml'), 'schema: spec-driven-org\n');
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('points Org changes at Org delta syntax instead of Markdown when no deltas are found', async () => {
    const report = await new Validator().validateChangeDeltaSpecs(changeDir, { format: 'org' });
    const noDeltas = report.issues.find((issue) =>
      issue.message.includes(VALIDATION_MESSAGES.CHANGE_NO_DELTAS)
    );
    expect(noDeltas?.message).toContain(VALIDATION_MESSAGES.GUIDE_NO_DELTAS_ORG);
    expect(noDeltas?.message).not.toContain('specs/http-server/spec.md');
    expect(noDeltas?.message).not.toContain('#### Scenario:');
  });

  it('keeps the Markdown guide for Markdown changes', async () => {
    const report = await new Validator().validateChangeDeltaSpecs(changeDir);
    const noDeltas = report.issues.find((issue) =>
      issue.message.includes(VALIDATION_MESSAGES.CHANGE_NO_DELTAS)
    );
    expect(noDeltas?.message).toContain(VALIDATION_MESSAGES.GUIDE_NO_DELTAS);
    expect(noDeltas?.message).not.toContain(VALIDATION_MESSAGES.GUIDE_NO_DELTAS_ORG);
  });

  it('uses Org section guidance when an Org spec omits required headings', async () => {
    const specPath = path.join(tempDir, 'spec.org');
    await fs.writeFile(specPath, '* Overview\nSomething.\n');
    const report = await new Validator().validateSpec(specPath, 'org');
    const issue = report.issues.find((candidate) =>
      candidate.message.includes('Spec must have a Purpose section')
    );
    expect(issue?.message).toContain(VALIDATION_MESSAGES.GUIDE_MISSING_SPEC_SECTIONS_ORG);
    expect(issue?.message).not.toContain('## Purpose');
  });
});
