import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROLE_CONTRACTS } from '../commands/workflow/role-contract.js';
import { buildDefaultDynamicInstructionEntries } from '../core/instruction-guidance-registry.js';
import {
  HUMAN_REVIEW_GUIDANCE,
  ORG_SKILL_GUIDANCE,
  TASK_START_RECOMMENDATION,
} from '../core/org-authoring-guidance.js';
import {
  getCommandTemplates,
  getSkillTemplates,
} from '../core/shared/skill-generation.js';
import { getOpsxProposeSkillTemplate } from '../core/templates/workflows/propose.js';
import { getRouterSkillTemplate } from '../core/templates/workflows/router.js';
import { getVerifyChangeSkillTemplate } from '../core/templates/workflows/verify-change.js';
import { COMMAND_REGISTRY } from './command-definitions/registry.js';
import { ROOT_OPTIONS } from './command-definitions/scopes.js';
import type { CommandSpec } from './command-definitions/types.js';
import { program } from './index.js';

export type CommandReferenceDiagnosticCode =
  | 'unknown_command'
  | 'unknown_option'
  | 'bare_hc_command';

export interface CommandReferenceSurface {
  readonly file: string;
  readonly text: string;
  readonly lineOffset?: number;
}

export interface CommandReferenceDiagnostic {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly code: CommandReferenceDiagnosticCode;
  readonly message: string;
}

interface IndexNode {
  readonly path: readonly string[];
  readonly children: Map<string, IndexNode>;
  spec?: CommandSpec;
}

interface CommandIndex {
  readonly root: IndexNode;
  readonly rootChildren: ReadonlySet<string>;
  readonly rootOptions: ReadonlySet<string>;
}

interface Candidate {
  readonly text: string;
  readonly line: number;
  readonly column: number;
  readonly strict: boolean;
}

interface HcCandidate {
  readonly line: number;
  readonly column: number;
}

interface Token {
  readonly value: string;
  readonly start: number;
}

interface InlineSpan {
  readonly start: number;
  readonly end: number;
  readonly contentStart: number;
  readonly contentEnd: number;
}

const WORKFLOW_TEMPLATE_FILES: Readonly<Record<string, string>> = {
  explore: 'src/core/templates/workflows/explore.ts',
  new: 'src/core/templates/workflows/new-change.ts',
  continue: 'src/core/templates/workflows/continue-change.ts',
  apply: 'src/core/templates/workflows/apply-change.ts',
  update: 'src/core/templates/workflows/update-change.ts',
  ff: 'src/core/templates/workflows/ff-change.ts',
  sync: 'src/core/templates/workflows/sync-specs.ts',
  archive: 'src/core/templates/workflows/archive-change.ts',
  'bulk-archive': 'src/core/templates/workflows/bulk-archive-change.ts',
  verify: 'src/core/templates/workflows/verify-change.ts',
  onboard: 'src/core/templates/workflows/onboard.ts',
  propose: 'src/core/templates/workflows/propose.ts',
};

function optionNames(flags: string): string[] {
  return [...flags.matchAll(/(?:^|,\s*)(-{1,2}[A-Za-z][A-Za-z0-9-]*)/gu)].map(
    (match) => match[1]!
  );
}

function buildCommandIndex(): CommandIndex {
  const root: IndexNode = { path: [], children: new Map() };
  for (const command of COMMAND_REGISTRY.commands) {
    let current = root;
    for (const segment of command.path) {
      let child = current.children.get(segment);
      if (!child) {
        child = { path: [...current.path, segment], children: new Map() };
        current.children.set(segment, child);
      }
      current = child;
    }
    current.spec = command;
  }

  return {
    root,
    rootChildren: new Set(root.children.keys()),
    rootOptions: new Set(ROOT_OPTIONS.flatMap((option) => optionNames(option.flags))),
  };
}

const COMMAND_INDEX = buildCommandIndex();

function maskRanges(line: string, ranges: readonly InlineSpan[]): string {
  if (ranges.length === 0) return line;
  const characters = [...line];
  for (const range of ranges) {
    for (let index = range.start; index < range.end; index += 1) {
      characters[index] = ' ';
    }
  }
  return characters.join('');
}

function findInlineSpans(line: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const backtickPattern = /(`+)([^`\n]*?)\1/gu;
  for (const match of line.matchAll(backtickPattern)) {
    const start = match.index;
    const end = start + match[0].length;
    const delimiterLength = match[1]!.length;
    spans.push({
      start,
      end,
      contentStart: start + delimiterLength,
      contentEnd: end - delimiterLength,
    });
  }

  const tildePattern = /~([^~\n]+?)~/gu;
  for (const match of line.matchAll(tildePattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (spans.some((span) => start < span.end && end > span.start)) continue;
    spans.push({
      start,
      end,
      contentStart: start + 1,
      contentEnd: end - 1,
    });
  }

  return spans.sort((left, right) => left.start - right.start);
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < input.length) {
    while (index < input.length && /\s/u.test(input[index]!)) index += 1;
    if (index >= input.length) break;
    const start = index;
    const character = input[index]!;
    if (character === '"' || character === "'") {
      index += 1;
      while (index < input.length) {
        if (input[index] === '\\') {
          index += 2;
          continue;
        }
        if (input[index] === character) {
          index += 1;
          break;
        }
        index += 1;
      }
    } else if (character === '<') {
      index += 1;
      while (index < input.length && input[index] !== '>') index += 1;
      if (index < input.length) index += 1;
    } else if (character === '[') {
      let depth = 0;
      while (index < input.length) {
        if (input[index] === '[') depth += 1;
        else if (input[index] === ']') {
          depth -= 1;
          index += 1;
          if (depth === 0) break;
          continue;
        }
        index += 1;
      }
    } else {
      while (index < input.length && !/\s/u.test(input[index]!)) index += 1;
    }
    tokens.push({ value: input.slice(start, index), start });
  }
  return tokens;
}

function cleanPathToken(value: string): string {
  return value
    .replace(/^[("'{]+/u, '')
    .replace(/[.,;:!?)}]+$/u, '');
}

function maskQuotedAndPlaceholders(text: string): string {
  const characters = [...text];
  let index = 0;
  while (index < characters.length) {
    const character = characters[index]!;
    if (character === '"' || character === "'") {
      const quote = character;
      characters[index] = ' ';
      index += 1;
      while (index < characters.length) {
        if (characters[index] === '\\') {
          characters[index] = ' ';
          if (index + 1 < characters.length) characters[index + 1] = ' ';
          index += 2;
          continue;
        }
        const current = characters[index]!;
        characters[index] = ' ';
        index += 1;
        if (current === quote) break;
      }
      continue;
    }
    if (character === '<') {
      while (index < characters.length) {
        const current = characters[index]!;
        characters[index] = ' ';
        index += 1;
        if (current === '>') break;
      }
      continue;
    }
    index += 1;
  }
  return characters.join('');
}

function allowedOptions(node: IndexNode): ReadonlySet<string> {
  if (node.path.length === 0) return COMMAND_INDEX.rootOptions;
  const flags = new Set<string>(['--help']);
  for (const option of node.spec?.options ?? []) {
    for (const name of optionNames(option.flags)) {
      if (name.startsWith('--')) flags.add(name);
    }
  }
  return flags;
}

function commandLabel(nodes: readonly IndexNode[]): string {
  return nodes
    .map((node) => ['tspec', ...node.path].join(' '))
    .join(' or ');
}

function commandFromCodeLine(line: string, allowUnprompted: boolean): Candidate | null {
  const leading = line.match(/^\s*/u)?.[0].length ?? 0;
  let cursor = leading;
  let rest = line.slice(cursor);

  const listMarker = rest.match(/^[-*+]\s+/u);
  if (listMarker) {
    cursor += listMarker[0].length;
    rest = rest.slice(listMarker[0].length);
  }
  const prompt = rest.match(allowUnprompted ? /^(?:[$>]\s+)/u : /^\$\s+/u);
  if (prompt) {
    cursor += prompt[0].length;
    rest = rest.slice(prompt[0].length);
  }
  if (!allowUnprompted && !prompt && leading < 2) return null;

  if (/^tspec(?:\s|$)/u.test(rest)) {
    return { text: rest, line: 0, column: cursor + 1, strict: true };
  }
  if (/^(?:sudo\s+)?hc(?:\s|$)/u.test(rest)) {
    return { text: rest, line: 0, column: cursor + 1, strict: true };
  }
  return null;
}

function findCommandStarts(text: string): number[] {
  const starts: number[] = [];
  for (const match of text.matchAll(/\btspec\b/gu)) {
    const next = text[match.index + match[0].length];
    if (next === undefined || /\s/u.test(next)) starts.push(match.index);
  }
  return starts;
}

function findGeneralCommandEnd(line: string, start: number, limit: number): number {
  const matcher = /\s(?:—|–)\s|;\s|,\s|\.(?:\s|$)|\s\/\s/gu;
  matcher.lastIndex = start + 'tspec'.length;
  const match = matcher.exec(line);
  return Math.min(match?.index ?? line.length, limit);
}

function collectCandidates(surface: CommandReferenceSurface): {
  readonly commands: Candidate[];
  readonly hc: HcCandidate[];
} {
  const commands: Candidate[] = [];
  const hc: HcCandidate[] = [];
  const lines = surface.text.replace(/\r\n?/gu, '\n').split('\n');
  const lineOffset = surface.lineOffset ?? 1;
  let fence: { readonly kind: 'markdown'; readonly marker: string } | { readonly kind: 'org' } | undefined;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    const lineNumber = lineOffset + lineIndex;
    const trimmed = line.trimStart();

    if (fence?.kind === 'markdown') {
      if (trimmed.startsWith(fence.marker)) {
        fence = undefined;
        continue;
      }
      const command = commandFromCodeLine(line, true);
      if (command) {
        if (command.text.startsWith('tspec')) {
          commands.push({ ...command, line: lineNumber });
        } else {
          hc.push({ line: lineNumber, column: command.column });
        }
      }
      continue;
    }
    if (fence?.kind === 'org') {
      if (/^#\+END_SRC\b/iu.test(trimmed)) {
        fence = undefined;
        continue;
      }
      const command = commandFromCodeLine(line, true);
      if (command) {
        if (command.text.startsWith('tspec')) {
          commands.push({ ...command, line: lineNumber });
        } else {
          hc.push({ line: lineNumber, column: command.column });
        }
      }
      continue;
    }

    const beginSource = /^#\+BEGIN_SRC\b/iu.test(trimmed);
    if (beginSource) {
      fence = { kind: 'org' };
      continue;
    }
    const markdownFence = trimmed.match(/^(```+|~~~+)/u);
    if (markdownFence) {
      fence = { kind: 'markdown', marker: markdownFence[1]! };
      continue;
    }

    const spans = findInlineSpans(line);
    for (const span of spans) {
      const content = line.slice(span.contentStart, span.contentEnd);
      const starts = findCommandStarts(content);
      for (let index = 0; index < starts.length; index += 1) {
        const start = starts[index]!;
        const end = starts[index + 1] ?? content.length;
        const command = content.slice(start, end).trimEnd();
        commands.push({
          text: command,
          line: lineNumber,
          column: span.contentStart + start + 1,
          strict: true,
        });
      }

      const hcMatch = /^(?:\$\s*)?(?:sudo\s+)?hc(?:\s|$)/u.exec(content.trimStart());
      if (hcMatch) {
        const leading = content.length - content.trimStart().length;
        const hcOffset = content.indexOf('hc', leading);
        hc.push({
          line: lineNumber,
          column: span.contentStart + hcOffset + 1,
        });
      }
    }

    const plain = commandFromCodeLine(line, false);
    if (plain) {
      if (plain.text.startsWith('tspec')) {
        commands.push({ ...plain, line: lineNumber });
      } else {
        hc.push({ line: lineNumber, column: plain.column });
      }
    }

    const masked = maskRanges(line, spans);
    for (const match of masked.matchAll(/\btspec\b/gu)) {
      const after = masked.slice(match.index + match[0].length);
      if (!/^\s/u.test(after)) continue;
      const nextToken = after.trimStart().match(/^\S+/u)?.[0] ?? '';
      if (
        !COMMAND_INDEX.rootChildren.has(cleanPathToken(nextToken)) &&
        !nextToken.startsWith('-') &&
        !nextToken.startsWith('<') &&
        !nextToken.startsWith('[')
      ) {
        continue;
      }
      if (nextToken.startsWith('<') || nextToken.startsWith('[')) continue;
      const nextCommand = masked
        .slice(match.index + match[0].length)
        .search(/\btspec\b/gu);
      const limit =
        nextCommand === -1
          ? masked.length
          : match.index + match[0].length + nextCommand;
      const end = findGeneralCommandEnd(masked, match.index, limit);
      commands.push({
        text: masked.slice(match.index, end).trimEnd(),
        line: lineNumber,
        column: match.index + 1,
        strict: false,
      });
    }

    for (const match of masked.matchAll(/\b(?:run|execute|invoke)\s+(?:sudo\s+)?hc\b/giu)) {
      const hcIndex = match.index + match[0].search(/hc\b/iu);
      hc.push({ line: lineNumber, column: hcIndex + 1 });
    }
  }

  return { commands, hc };
}

function reportUnknownCommand(
  diagnostics: CommandReferenceDiagnostic[],
  surface: CommandReferenceSurface,
  candidate: Candidate,
  token: Token,
  attemptedPath: readonly string[]
): void {
  diagnostics.push({
    file: surface.file,
    line: candidate.line,
    column: candidate.column + token.start,
    code: 'unknown_command',
    message: `Unknown command 'tspec ${attemptedPath.join(' ')}'.`,
  });
}

function validateCommandCandidate(
  candidate: Candidate,
  surface: CommandReferenceSurface
): CommandReferenceDiagnostic[] {
  const diagnostics: CommandReferenceDiagnostic[] = [];
  const tokens = tokenize(candidate.text);
  if (tokens.length === 0 || tokens[0]!.value !== 'tspec') return diagnostics;

  let resolutions: IndexNode[] = [COMMAND_INDEX.root];
  let cursor = 1;
  let current = COMMAND_INDEX.root;

  while (cursor < tokens.length) {
    const token = tokens[cursor]!;
    const raw = token.value;
    if (
      raw.startsWith('-') ||
      raw.startsWith('<') ||
      raw.startsWith('[') ||
      raw.startsWith('|')
    ) {
      break;
    }

    const clean = cleanPathToken(raw);
    if (clean.length === 0) break;
    const alternatives = clean.split(/[|/]/u).filter(Boolean);
    const matched = alternatives.map((name) => current.children.get(name));
    if (matched.every((node): node is IndexNode => node !== undefined)) {
      resolutions = matched;
      cursor += 1;
      if (resolutions.every((node) => node.children.size === 0)) break;
      if (resolutions.length > 1) break;
      current = resolutions[0]!;
      continue;
    }

    if (resolutions.some((node) => node.children.size > 0)) {
      if (!candidate.strict) return [];
      const missing = alternatives.find((name) => !current.children.has(name)) ?? clean;
      reportUnknownCommand(
        diagnostics,
        surface,
        candidate,
        token,
        [...current.path, missing]
      );
      return diagnostics;
    }
    break;
  }

  const masked = maskQuotedAndPlaceholders(candidate.text);
  for (const match of masked.matchAll(/(?<![A-Za-z0-9_-])(--[A-Za-z][A-Za-z0-9-]*)/gu)) {
    const flag = match[1]!;
    if (resolutions.some((node) => allowedOptions(node).has(flag))) continue;
    diagnostics.push({
      file: surface.file,
      line: candidate.line,
      column: candidate.column + match.index,
      code: 'unknown_option',
      message:
        flag === '--full'
          ? `Option '--full' is not registered for '${commandLabel(resolutions)}'; use a named flag or --report full where supported.`
          : `Unknown option '${flag}' for '${commandLabel(resolutions)}'.`,
    });
  }

  return diagnostics;
}

export function validateCommandReferences(
  surface: CommandReferenceSurface
): CommandReferenceDiagnostic[] {
  const { commands, hc } = collectCandidates(surface);
  const diagnostics: CommandReferenceDiagnostic[] = [];
  for (const candidate of commands) {
    diagnostics.push(...validateCommandCandidate(candidate, surface));
  }
  for (const candidate of hc) {
    diagnostics.push({
      file: surface.file,
      line: candidate.line,
      column: candidate.column,
      code: 'bare_hc_command',
      message: "Bare 'hc' commands are not allowed in model-visible guidance; point to 'torcho' instead.",
    });
  }

  const unique = new Map<string, CommandReferenceDiagnostic>();
  for (const diagnostic of diagnostics) {
    unique.set(
      `${diagnostic.file}:${diagnostic.line}:${diagnostic.column}:${diagnostic.code}:${diagnostic.message}`,
      diagnostic
    );
  }
  return [...unique.values()].sort(
    (left, right) =>
      left.line - right.line ||
      left.column - right.column ||
      left.code.localeCompare(right.code)
  );
}

export function formatCommandReferenceDiagnostic(
  diagnostic: CommandReferenceDiagnostic
): string {
  return `${diagnostic.file}:${diagnostic.line}:${diagnostic.column} [${diagnostic.code}] ${diagnostic.message}`;
}

function listFiles(
  root: string,
  directory: string,
  extensions: ReadonlySet<string>
): string[] {
  const start = path.join(root, directory);
  if (!existsSync(start)) return [];
  const files: string[] = [];
  const pending = [start];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (lstatSync(absolute).isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        pending.push(absolute);
      } else if (entry.isFile() && extensions.has(path.extname(entry.name))) {
        files.push(absolute);
      }
    }
  }
  return files.sort();
}

function relativeFile(root: string, absolute: string): string {
  return path.relative(root, absolute).split(path.sep).join('/');
}

function renderedSurface(file: string, text: string): CommandReferenceSurface {
  return { file: `rendered:${file}`, text };
}

function commandPath(command: typeof program): readonly string[] {
  const names: string[] = [];
  let current: typeof program | null = command;
  while (current && current.parent) {
    names.unshift(current.name());
    current = current.parent;
  }
  return names;
}

function runtimeCommand(path: readonly string[]): typeof program | undefined {
  let current: typeof program | undefined = program;
  for (const segment of path) {
    current = current.commands.find((candidate) => candidate.name() === segment);
    if (!current) return undefined;
  }
  return current;
}

function helpSurfaces(): CommandReferenceSurface[] {
  const surfaces: CommandReferenceSurface[] = [
    { file: 'help:tspec --help', text: program.helpInformation() },
  ];
  const paths = new Set<string>();
  function visit(command: typeof program): void {
    const path = commandPath(command);
    if (path.length > 0) paths.add(path.join(' '));
    for (const child of command.commands) visit(child);
  }
  visit(program);

  for (const path of [...paths].sort()) {
    const command = runtimeCommand(path.split(' '));
    if (!command) continue;
    surfaces.push({
      file: `help:tspec ${path} --help`,
      text: command.helpInformation(),
    });
  }
  return surfaces;
}

export function collectDefaultCommandReferenceSurfaces(
  root: string
): CommandReferenceSurface[] {
  const surfaces: CommandReferenceSurface[] = [];
  const fileGroups: Array<[string, ReadonlySet<string>]> = [
    ['skills', new Set(['.md'])],
    ['schemas', new Set(['.yaml', '.yml', '.org', '.md', '.mmd'])],
    ['instructions', new Set(['.md', '.org'])],
  ];
  for (const [directory, extensions] of fileGroups) {
    for (const file of listFiles(root, directory, extensions)) {
      surfaces.push({
        file: relativeFile(root, file),
        text: readFileSync(file, 'utf8'),
      });
    }
  }

  for (const { template, dirName } of getSkillTemplates()) {
    surfaces.push(
      renderedSurface('src/core/templates/skill-templates.ts', template.instructions)
    );
    for (const [name, content] of Object.entries(template.references ?? {})) {
      surfaces.push(
        renderedSurface(
          `src/core/templates/skill-templates.ts#${dirName}/references/${name}`,
          content
        )
      );
    }
  }
  surfaces.push(
    renderedSurface(
      'src/core/templates/workflows/router.ts',
      getRouterSkillTemplate().instructions
    ),
    renderedSurface(
      'src/core/templates/workflows/propose.ts',
      getOpsxProposeSkillTemplate().instructions
    ),
    renderedSurface(
      'src/core/templates/workflows/verify-change.ts',
      getVerifyChangeSkillTemplate().instructions
    )
  );

  for (const { template, id } of getCommandTemplates()) {
    surfaces.push(
      renderedSurface(
        WORKFLOW_TEMPLATE_FILES[id] ?? `src/core/templates/workflows/${id}.ts`,
        template.content
      )
    );
  }

  surfaces.push(
    renderedSurface('src/core/org-authoring-guidance.ts', ORG_SKILL_GUIDANCE),
    renderedSurface('src/core/org-authoring-guidance.ts', HUMAN_REVIEW_GUIDANCE),
    renderedSurface('src/core/org-authoring-guidance.ts', TASK_START_RECOMMENDATION)
  );
  for (const [role, lines] of Object.entries(ROLE_CONTRACTS)) {
    surfaces.push(
      renderedSurface(
        `src/commands/workflow/role-contract.ts#${role}`,
        lines.join('\n')
      )
    );
  }

  for (const entry of buildDefaultDynamicInstructionEntries()) {
    surfaces.push({
      file: entry.source.file,
      text: entry.command,
      lineOffset: entry.source.line,
    });
    surfaces.push({
      file: entry.source.file,
      text: entry.segments.join('\n'),
      lineOffset: entry.source.line,
    });
  }

  surfaces.push(...helpSurfaces());
  return surfaces;
}

export function collectCommandReferenceDiagnostics(
  surfaces: readonly CommandReferenceSurface[]
): CommandReferenceDiagnostic[] {
  return surfaces.flatMap(validateCommandReferences);
}
