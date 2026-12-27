import { promises as fs } from 'fs';
import path from 'path';

import { OrgDocument } from './parsers/org-structure.js';
import { discoverSpecFiles } from '../utils/spec-discovery.js';

export interface SpecListItem {
  /** Capability path relative to the specs root, forward-slash separated on every platform. */
  id: string;
  /** Absolute path of the discovered spec file. */
  specFile: string;
  /** Value of the #+TITLE keyword (Org) or first # heading (Markdown), or the capability path when absent. */
  title: string;
}

export interface SpecSearchHit {
  id: string;
  specFile: string;
  /** 1-based line number inside specFile. */
  line: number;
  /** Trimmed text of the matching line. */
  excerpt: string;
}

function titleOf(content: string, id: string, specFilename: 'spec.md' | 'spec.org'): string {
  if (specFilename === 'spec.md') {
    return content.match(/^#\s+(.+?)\s*$/m)?.[1] || id;
  }
  return new OrgDocument(content).keywords.find((keyword) => keyword.key === 'TITLE')?.value || id;
}

export async function listSpecs(
  specsDir: string,
  specFilename: 'spec.md' | 'spec.org' = 'spec.org',
): Promise<SpecListItem[]> {
  const discovered = await discoverSpecFiles(path.resolve(specsDir), specFilename);
  return Promise.all(
    discovered.map(async ({ id, specFile }) => {
      const content = await fs.readFile(specFile, 'utf-8');
      return { id, specFile, title: titleOf(content, id, specFilename) };
    }),
  );
}

export async function searchSpecs(
  specsDir: string,
  query: string,
  specFilename: 'spec.md' | 'spec.org' = 'spec.org',
): Promise<SpecSearchHit[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) throw new Error('Search query must not be empty.');
  const discovered = await discoverSpecFiles(path.resolve(specsDir), specFilename);
  const hits: SpecSearchHit[] = [];
  for (const { id, specFile } of discovered) {
    const content = await fs.readFile(specFile, 'utf-8');
    const lines = specFilename === 'spec.org' ? new OrgDocument(content).lines : content.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!line.toLowerCase().includes(needle)) continue;
      hits.push({ id, specFile, line: index + 1, excerpt: line.trim() });
    }
  }
  return hits;
}
