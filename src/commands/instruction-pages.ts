import { fileURLToPath } from 'node:url';

import {
  filterInstructionEntriesByPrefix,
  formatInstructionSummary,
  listInstructionChildren,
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
  if (options.files === true) {
    const files = filterInstructionEntriesByPrefix(visibleInstructionEntries(index), options.prefix ?? id)
      .map((entry) => entry.relativePath).sort();
    if (options.json) {
      console.log(JSON.stringify(files, null, 2));
      return;
    }
    console.log(files.join('\n'));
    return;
  }

  const exact = id !== undefined && options.list !== true ? index.pages.get(id) : undefined;
  if (exact?.visibility === 'public') {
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

  if (id !== undefined && options.content === true) {
    throw unknownInstructionId(id);
  }
  const directory = (options.prefix ?? id)?.trim().replace(/\.+$/u, '');
  const children = listInstructionChildren(index, directory).map(({ key, ...summary }) => ({ id: key, ...summary }));
  if (options.json) {
    console.log(JSON.stringify(children, null, 2));
    return;
  }
  console.log(children.map(({ id: key, description, hasChildren }) =>
    `${key}${hasChildren ? '/' : ''}${description ? ` — ${description}` : ''}`
  ).join('\n'));
}
