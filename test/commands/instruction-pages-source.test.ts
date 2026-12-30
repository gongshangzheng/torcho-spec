import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadInstructionIndex, readInstructionEntry } from '../../src/core/instruction-registry.js';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      fs.rm(directory, { recursive: true, force: true })
    )
  );
});

describe('built-in Instruction source override', () => {
  it('serves pages from the directory the standalone binary sets', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'instruction-source-'));
    temporaryDirectories.push(directory);
    await fs.writeFile(
      path.join(directory, 'custom.md'),
      ['---', 'description: Custom standalone page.', '---', 'Use this page.', ''].join('\n'),
      'utf8'
    );

    const pages = await import('../../src/commands/instruction-pages.js');
    expect(pages.getBuiltinInstructionSourceRoot()).toContain('instructions');

    let reads = 0;
    pages.setBuiltinInstructionSourceRoot(() => {
      reads += 1;
      return directory;
    });
    expect(reads).toBe(0);
    expect(pages.getBuiltinInstructionSourceRoot()).toBe(directory);
    expect(reads).toBe(1);
    const index = await loadInstructionIndex(pages.getBuiltinInstructionSourceRoot());
    const page = await readInstructionEntry(index, 'custom');
    expect(page).toEqual({
      id: 'custom',
      description: 'Custom standalone page.',
      file: 'custom.md',
      body: 'Use this page.\n',
    });
  });
});
