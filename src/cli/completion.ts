import { COMMAND_REGISTRY } from './command-definitions/registry.js';
import { ROOT_OPTIONS } from './command-definitions/scopes.js';
import type { CommandRegistry, CommandSpec, OptionSpec } from './command-definitions/types.js';

export type CompletionShell = 'bash' | 'zsh' | 'fish';

export interface CompletionContext {
  readonly researchEnabled?: boolean;
}

export interface CompletionOption {
  readonly flags: string;
  readonly names: readonly string[];
  readonly description: string;
  readonly takesValue: boolean;
  readonly choices: readonly string[];
}

export interface CompletionNode {
  readonly name: string;
  readonly description: string;
  readonly path: readonly string[];
  readonly options: readonly CompletionOption[];
  readonly subcommands: readonly CompletionNode[];
}

export interface CompletionTree extends CompletionNode {
  readonly name: 'tspec';
  readonly path: readonly [];
}

interface MutableNode {
  readonly name: string;
  description: string;
  readonly path: readonly string[];
  options: readonly CompletionOption[];
  readonly children: Map<string, MutableNode>;
}

function optionFromFlags(
  flags: string,
  description: string,
  takesValue: boolean,
  choices: readonly string[] = []
): CompletionOption {
  return {
    flags,
    names: [...flags.matchAll(/(?:^|,\s*)(-{1,2}[A-Za-z][A-Za-z0-9-]*)/gu)].map(
      (match) => match[1]!
    ),
    description,
    takesValue,
    choices,
  };
}

function optionFromSpec(spec: OptionSpec): CompletionOption {
  return optionFromFlags(
    spec.flags,
    spec.description,
    spec.mode !== 'boolean' && spec.mode !== 'negative',
    spec.choices
  );
}

const ROOT_COMPLETION_OPTIONS = ROOT_OPTIONS.map(optionFromSpec);
const HELP_OPTION = ROOT_COMPLETION_OPTIONS.find((option) =>
  option.names.includes('--help')
)!;

function nodeOptions(spec: CommandSpec | undefined): readonly CompletionOption[] {
  if (!spec) return [HELP_OPTION];
  return [...spec.options.map(optionFromSpec), HELP_OPTION];
}

export function isCommandVisible(spec: CommandSpec, context: CompletionContext = {}): boolean {
  return spec.visibility !== 'research-enabled' || context.researchEnabled === true;
}

function newNode(
  name: string,
  description: string,
  path: readonly string[],
  options: readonly CompletionOption[]
): MutableNode {
  return { name, description, path, options, children: new Map() };
}

function freezeNode(node: MutableNode): CompletionNode {
  return {
    name: node.name,
    description: node.description,
    path: node.path,
    options: node.options,
    subcommands: [...node.children.values()].map(freezeNode),
  };
}

export function buildCompletionTree(
  context: CompletionContext = {},
  registry: CommandRegistry = COMMAND_REGISTRY
): CompletionTree {
  const root = newNode(
    'tspec',
    'AI-native system for spec-driven development',
    [],
    ROOT_COMPLETION_OPTIONS
  );

  for (const command of registry.commands) {
    if (!isCommandVisible(command, context)) continue;

    let current = root;
    for (let index = 0; index < command.path.length; index += 1) {
      const segment = command.path[index]!;
      let child = current.children.get(segment);
      if (!child) {
        const path = command.path.slice(0, index + 1);
        const scope = index === 0
          ? registry.scopes.find((candidate) => candidate.name === segment)
          : undefined;
        child = newNode(segment, scope?.description ?? '', path, [HELP_OPTION]);
        current.children.set(segment, child);
      }
      current = child;
    }

    current.description = command.description;
    current.options = nodeOptions(command);
  }

  return freezeNode(root) as CompletionTree;
}

export function findCompletionNode(
  tree: CompletionTree,
  path: readonly string[]
): CompletionNode | undefined {
  let current: CompletionNode | undefined = tree;
  for (const segment of path) {
    current = current?.subcommands.find((candidate) => candidate.name === segment);
    if (!current) return undefined;
  }
  return current;
}

export function getCompletionCandidates(node: CompletionNode): readonly string[] {
  return [
    ...node.subcommands.map((candidate) => candidate.name),
    ...node.options.flatMap((candidate) => candidate.names),
  ];
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function bashScript(tree: CompletionTree): string {
  const transitions: string[] = [];
  const branches: string[] = [];

  function visit(node: CompletionNode): void {
    for (const child of node.subcommands) {
      transitions.push(`"${node.path.join(' ')}|${child.name}"`);
    }
    const pathPattern = node.path.length === 0 ? '""' : `"${node.path.join(' ')}"`;
    const words = getCompletionCandidates(node).join(' ');
    branches.push(`    ${pathPattern}) COMPREPLY=( $(compgen -W ${shellQuote(words)} -- "$cur") ) ;;`);
    for (const child of node.subcommands) visit(child);
  }

  visit(tree);

  return [
    '# bash completion for tspec',
    '_tspec_has_subcommand() {',
    '  case "$1|$2" in',
    `    ${transitions.join('|')}) return 0 ;;`,
    '    *) return 1 ;;',
    '  esac',
    '}',
    '',
    '_tspec_complete() {',
    '  local cur path word i',
    '  cur="${COMP_WORDS[COMP_CWORD]}"',
    '  path=""',
    '  for ((i = 1; i < COMP_CWORD; i++)); do',
    '    word="${COMP_WORDS[i]}"',
    '    case "$word" in',
    '      -*) continue ;;',
    '    esac',
    '    if [ -z "$path" ] || _tspec_has_subcommand "$path" "$word"; then',
    '      path="${path:+$path }$word"',
    '    fi',
    '  done',
    '  case "$path" in',
    ...branches,
    '    *) COMPREPLY=() ;;',
    '  esac',
    '}',
    'complete -F _tspec_complete tspec',
    '',
  ].join('\n');
}

function zshScript(tree: CompletionTree): string {
  const transitions: string[] = [];
  const branches: string[] = [];

  function visit(node: CompletionNode): void {
    for (const child of node.subcommands) {
      transitions.push(`"${node.path.join(' ')}|${child.name}"`);
    }
    const pathPattern = node.path.length === 0 ? '""' : `"${node.path.join(' ')}"`;
    const words = getCompletionCandidates(node).map(shellQuote).join(' ');
    branches.push(`    ${pathPattern}) candidates=(${words}) ;;`);
    for (const child of node.subcommands) visit(child);
  }

  visit(tree);

  return [
    '#compdef tspec',
    '',
    '_tspec_has_subcommand() {',
    '  case "$1|$2" in',
    `    ${transitions.join('|')}) return 0 ;;`,
    '    *) return 1 ;;',
    '  esac',
    '}',
    '',
    '_tspec() {',
    '  local path word i',
    '  local -a candidates',
    '  path=""',
    '  for ((i = 2; i < CURRENT; i++)); do',
    '    word="${words[i]}"',
    '    if [[ "$word" == -* ]]; then',
    '      continue',
    '    fi',
    '    if [[ -z "$path" ]] || _tspec_has_subcommand "$path" "$word"; then',
    '      path="${path:+$path }$word"',
    '    fi',
    '  done',
    '  case "$path" in',
    ...branches,
    '    *) candidates=() ;;',
    '  esac',
    '  compadd -- "${candidates[@]}"',
    '}',
    '',
    'compdef _tspec tspec',
    '',
  ].join('\n');
}

function fishScript(tree: CompletionTree): string {
  const transitions: string[] = [];
  const branches: string[] = [];

  function visit(node: CompletionNode): void {
    for (const child of node.subcommands) {
      transitions.push(shellQuote(`${node.path.join(' ')}|${child.name}`));
    }
    const pathPattern = node.path.length === 0 ? "''" : shellQuote(node.path.join(' '));
    const words = getCompletionCandidates(node).map(shellQuote).join(' ');
    branches.push(`        case ${pathPattern}`, `            printf '%s\\n' ${words}`);
    for (const child of node.subcommands) visit(child);
  }

  visit(tree);

  return [
    '# fish completion for tspec',
    'function __tspec_has_subcommand',
    "    set -l key (string join '|' -- \"$argv[1]\" \"$argv[2]\")",
    '    switch "$key"',
    `        case ${transitions.join(' ')}`,
    '            return 0',
    '        case \'*\'',
    '            return 1',
    '    end',
    'end',
    '',
    'function __tspec_complete',
    "    set -l path ''",
    '    set -l tokens (commandline -opc)',
    '    set -e tokens[1]',
    '    for word in $tokens',
    "        if string match -q -- '-*' $word",
    '            continue',
    '        end',
    '        if test -z "$path"; or __tspec_has_subcommand "$path" "$word"',
    '            if test -z "$path"',
    '                set path $word',
    '            else',
    '                set path "$path $word"',
    '            end',
    '        end',
    '    end',
    '    switch "$path"',
    ...branches,
    '        case \'*\'',
    '    end',
    'end',
    '',
    "complete -c tspec -f -a '(__tspec_complete)'",
    '',
  ].join('\n');
}

export function generateCompletionScript(
  shell: CompletionShell,
  context: CompletionContext = {}
): string {
  const tree = buildCompletionTree(context);
  switch (shell) {
    case 'bash':
      return bashScript(tree);
    case 'zsh':
      return zshScript(tree);
    case 'fish':
      return fishScript(tree);
  }
}
