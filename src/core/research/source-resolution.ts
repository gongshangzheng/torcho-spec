import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  parseResearchSource,
  type ResearchOrgDocument,
} from './org-entity-model.js';
import type { ReasoningDiagnostic } from './reasoning-records.js';

export interface ResearchSourceRoots {
  readonly repos?: Readonly<Record<string, string>>;
  readonly artifacts?: Readonly<Record<string, string>>;
}

function isContained(rootDir: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidate);
  return (
    resolvedCandidate === resolvedRoot ||
    resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
  );
}

/**
 * Resolves every non-empty :SOURCE: strictly against the declared local repo
 * checkouts and artifact store roots without guessing across undeclared
 * worktrees. Missing :SOURCE: means no source; empty or invalid syntax is
 * reported as source_empty or invalid_source; missing roots, commits, or
 * artifact versions are reported as source_unreachable.
 */
export function resolveResearchSources(
  documents: readonly ResearchOrgDocument[],
  sourceRoots: ResearchSourceRoots
): readonly ReasoningDiagnostic[] {
  const diagnostics: ReasoningDiagnostic[] = [];
  for (const doc of documents) {
    for (const record of doc.records) {
      if (!Object.prototype.hasOwnProperty.call(record.properties, 'SOURCE')) continue;
      const raw = record.properties.SOURCE;
      if (raw.trim() === '') {
        diagnostics.push({
          code: 'source_empty',
          message: `:SOURCE: on ${record.type} '${record.uuid}' must not be empty`,
          sourcePath: doc.sourcePath,
          line: record.line,
          entityId: record.uuid,
        });
        continue;
      }
      const parsed = parseResearchSource(raw);
      if (!parsed) {
        diagnostics.push({
          code: 'invalid_source',
          message: `:SOURCE: '${raw}' on ${record.type} '${record.uuid}' does not match repo:<name>:<path>@<commit> or artifact:<id>@<version>`,
          sourcePath: doc.sourcePath,
          line: record.line,
          entityId: record.uuid,
        });
        continue;
      }
      if (parsed.kind === 'repo') {
        const checkout = sourceRoots.repos?.[parsed.name];
        const targetPath = checkout ? path.resolve(checkout, parsed.target) : undefined;
        if (!checkout || !existsSync(checkout) || !targetPath || !isContained(checkout, targetPath) || parsed.commitOrVersion.startsWith('-')) {
          diagnostics.push({
            code: 'source_unreachable',
            message: `:SOURCE: repo '${parsed.name}' path '${parsed.target}' cannot be resolved inside declared checkout`,
            sourcePath: doc.sourcePath,
            line: record.line,
            entityId: record.uuid,
          });
          continue;
        }
        try {
          execFileSync(
            'git',
            ['-C', checkout, 'cat-file', '-e', `${parsed.commitOrVersion}:${parsed.target}`],
            { stdio: 'ignore' }
          );
        } catch {
          diagnostics.push({
            code: 'source_unreachable',
            message: `:SOURCE: repo '${parsed.name}' object '${parsed.commitOrVersion}:${parsed.target}' is unreachable in declared checkout`,
            sourcePath: doc.sourcePath,
            line: record.line,
            entityId: record.uuid,
          });
        }
        continue;
      }

      const artifactRoot = sourceRoots.artifacts?.[parsed.name];
      const versionPath = artifactRoot ? path.resolve(artifactRoot, parsed.commitOrVersion) : undefined;
      if (!artifactRoot || !existsSync(artifactRoot) || !versionPath || !isContained(artifactRoot, versionPath) || !existsSync(versionPath)) {
        diagnostics.push({
          code: 'source_unreachable',
          message: `:SOURCE: artifact '${parsed.name}@${parsed.commitOrVersion}' is unreachable in declared artifact store`,
          sourcePath: doc.sourcePath,
          line: record.line,
          entityId: record.uuid,
        });
      }
    }
  }
  return diagnostics;
}
