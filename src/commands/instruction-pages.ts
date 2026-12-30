import { fileURLToPath } from 'node:url';

import {
  filterInstructionEntriesByPrefix,
  formatInstructionListLine,
  formatInstructionSummary,
  loadInstructionIndex,
  readInstructionEntry,
  toInstructionEntrySummary,
  visibleInstructionEntries,
} from '../core/instruction-registry.js';
import { StoreError } from '../core/store/errors.js';

let builtinInstructionSourceRootOverride: (() => string) | undefined;

export function setBuiltinInstructionSourceRoot(resolveRoot: () => string): void {
  builtinInstructionSourceRootOverride = resolveRoot;
}

export function getBuiltinInstructionSourceRoot(): string {
  if (builtinInstructionSourceRootOverride) return builtinInstructionSourceRootOverride();
  return fileURLToPath(new URL('../../instructions/', import.meta.url));
}

export interface InstructionOptions {
  list?: boolean;
  prefix?: string;
  files?: boolean;
  content?: boolean;
  json?: boolean;
}

function unknownInstructionId(id: string): StoreError {
  return new StoreError(
    `unknown instruction id '${id}'; run tspec instruction --list`,
    'unknown_instruction_key',
    { target: id }
  );
}

export async function instructionCommand(
  id: string | undefined,
  options: InstructionOptions
): Promise<void> {
  if (options.list === true && options.content === true) {
    throw new Error('--list and --content are mutually exclusive.');
  }
  if (options.files === true && options.content === true) {
    throw new Error('--files and --content are mutually exclusive.');
  }
  if (options.files === true && options.list === true) {
    throw new Error('--files and --list are mutually exclusive.');
  }
  if (options.content === true && id === undefined) {
    throw new Error('Missing required <id> when --content is used.');
  }

  const index = await loadInstructionIndex(getBuiltinInstructionSourceRoot());
  const listPrefix = options.prefix ?? id;
  const entries = filterInstructionEntriesByPrefix(
    visibleInstructionEntries(index),
    options.list === true || options.files === true ? listPrefix : options.prefix
  );

  if (options.files === true) {
    const files = entries.map((entry) => entry.relativePath).sort();
    if (options.json) {
      console.log(JSON.stringify(files, null, 2));
      return;
    }
    console.log(files.join('\n'));
    return;
  }

  if (options.list === true || id === undefined) {
    const summaries = entries.map(toInstructionEntrySummary);
    if (options.json) {
      console.log(JSON.stringify(summaries, null, 2));
      return;
    }
    console.log(summaries.map(formatInstructionListLine).join('\n'));
    return;
  }

  const exact = entries.find((entry) => entry.key === id);
  if (exact) {
    if (options.content === true) {
      const page = await readInstructionEntry(index, exact.key);
      if (options.json) {
        console.log(JSON.stringify(page, null, 2));
        return;
      }
      process.stdout.write(page.body.endsWith('\n') ? page.body : `${page.body}\n`);
      return;
    }
    const summary = toInstructionEntrySummary(exact);
    if (options.json) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    console.log(formatInstructionSummary(summary));
    return;
  }

  const children = filterInstructionEntriesByPrefix(entries, id);
  if (children.length > 0) {
    if (options.content === true) {
      throw unknownInstructionId(id);
    }
    const summaries = children.map(toInstructionEntrySummary);
    if (options.json) {
      console.log(JSON.stringify(summaries, null, 2));
      return;
    }
    console.log(summaries.map(formatInstructionListLine).join('\n'));
    return;
  }

  throw unknownInstructionId(id);
}
