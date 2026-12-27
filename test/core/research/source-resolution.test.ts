import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProjectConfigSchema } from '../../../src/core/project-config.js';
import { RESEARCH_TYP_TODO_VALUE } from '../../../src/core/research/org-entity-model.js';
import {
  parseReasoningDocument,
  ReasoningValidationError,
} from '../../../src/core/research/reasoning-records.js';
import { resolveResearchSources } from '../../../src/core/research/source-resolution.js';

const DOMAIN_ID = '1e0a6d51-6f31-4d78-942f-068cf9ad08f1';
const DEF_ID = '39f7a233-24dd-4d29-925f-936b3b74439f';
const AXIOM_ID = 'afb9dd3f-8141-4b96-a24b-d59f4b1395ec';
const OBS_ID = '55bda36f-9988-4992-a1c8-48e6f0473ee3';
const SCOPE = 'synthetic-noisy-speech@2026-12';

function header(): string {
  return [
    `#+TYP_TODO: ${RESEARCH_TYP_TODO_VALUE}`,
    `#+DOMAIN_ID: ${DOMAIN_ID}`,
    '#+DOMAIN_VERSION: research-v1',
    '#+DOMAIN_SCOPE: audio-attention',
    '#+DOMAIN_READERS: owner,research-agent',
    '',
  ].join('\n');
}

function initTempGitRepo(root: string): string {
  const repoDir = path.join(root, 'asr-eval');
  mkdirSync(path.join(repoDir, 'docs'), { recursive: true });
  writeFileSync(path.join(repoDir, 'docs', 'eval.org'), 'WER spec\n', 'utf-8');
  execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'test@example.invalid'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'Test User'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', repoDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
  return execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

describe('SOURCE reachability resolution and duplicate AUTHOR_ID', () => {
  it('resolves real git repo commits and artifact versions and rejects missing/escaped roots', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'tspec-source-resolve-'));
    try {
      const commit = initTempGitRepo(root);
      const artifactRoot = path.join(root, 'artifacts', 'dataset-manifest');
      mkdirSync(path.join(artifactRoot, '2026-12'), { recursive: true });

      const config = ProjectConfigSchema.parse({
        schema: 'spec-driven-org',
        research: {
          enabled: true,
          sources: {
            repos: { 'asr-eval': path.join(root, 'asr-eval') },
            artifacts: { 'dataset-manifest': artifactRoot },
          },
        },
      });

      const validDoc = parseReasoningDocument(
        [
          header(),
          '** DEF WER',
          ':PROPERTIES:',
          `:ID: ${DEF_ID}`,
          `:SOURCE: repo:asr-eval:docs/eval.org@${commit}`,
          `:SCOPE: ${SCOPE}`,
          ':END:',
          '** AXIOM Corpus',
          ':PROPERTIES:',
          `:ID: ${AXIOM_ID}`,
          ':SOURCE: artifact:dataset-manifest@2026-12',
          `:SCOPE: ${SCOPE}`,
          ':END:',
          '** DEF Sourceless',
          ':PROPERTIES:',
          `:ID: ${OBS_ID}`,
          `:SCOPE: ${SCOPE}`,
          ':END:',
        ].join('\n'),
        'valid.org'
      );
      expect(resolveResearchSources([validDoc], config.research!.sources!)).toEqual([]);

      const unreachableDoc = parseReasoningDocument(
        [
          header(),
          '** DEF Missing commit',
          ':PROPERTIES:',
          `:ID: ${DEF_ID}`,
          ':SOURCE: repo:asr-eval:docs/eval.org@deadbeefdeadbeef',
          `:SCOPE: ${SCOPE}`,
          ':END:',
          '** AXIOM Missing artifact version',
          ':PROPERTIES:',
          `:ID: ${AXIOM_ID}`,
          ':SOURCE: artifact:dataset-manifest@missing-v9',
          `:SCOPE: ${SCOPE}`,
          ':END:',
          '** DEF Escaping repo path',
          ':PROPERTIES:',
          `:ID: ${OBS_ID}`,
          `:SOURCE: repo:asr-eval:../outside.org@${commit}`,
          `:SCOPE: ${SCOPE}`,
          ':END:',
        ].join('\n'),
        'unreachable.org'
      );
      const diagnostics = resolveResearchSources([unreachableDoc], config.research!.sources!);
      expect(diagnostics.map((d) => [d.code, d.entityId])).toEqual([
        ['source_unreachable', DEF_ID],
        ['source_unreachable', AXIOM_ID],
        ['source_unreachable', OBS_ID],
      ]);

      expect(resolveResearchSources([validDoc], {})).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'source_unreachable', entityId: DEF_ID }),
          expect.objectContaining({ code: 'source_unreachable', entityId: AXIOM_ID }),
        ])
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects duplicate :AUTHOR_ID: with duplicate_author_id', () => {
    const content = [
      header(),
      '** HYP Duplicate author',
      ':PROPERTIES:',
      `:ID: ${DEF_ID}`,
      ':STATE: researching',
      `:QUESTION: ${AXIOM_ID}`,
      ':AUTHOR_ID: agent-1',
      ':AUTHOR_ID: agent-2',
      `:SCOPE: ${SCOPE}`,
      ':END:',
    ].join('\n');
    try {
      parseReasoningDocument(content, 'dup-author.org');
      expect.unreachable('expected duplicate_author_id');
    } catch (error) {
      expect(error).toBeInstanceOf(ReasoningValidationError);
      expect((error as ReasoningValidationError).code).toBe('duplicate_author_id');
    }
  });
});
