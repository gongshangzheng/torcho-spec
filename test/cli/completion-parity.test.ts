import { describe, expect, it } from 'vitest';
import type { Command } from 'commander';
import { program } from '../../src/cli/index.js';
import { COMMAND_REGISTRY } from '../../src/cli/command-definitions/registry.js';
import type { CommandRegistry } from '../../src/cli/command-definitions/types.js';
import {
  buildCompletionTree,
  findCompletionNode,
  generateCompletionScript,
  getCompletionCandidates,
  type CompletionNode,
  type CompletionShell,
} from '../../src/cli/completion.js';

function runtimeCommand(path: readonly string[]): Command {
  let current = program;
  for (const segment of path) {
    const child = current.commands.find((candidate) => candidate.name() === segment);
    if (!child) throw new Error(`Missing runtime command: tspec ${path.join(' ')}`);
    current = child;
  }
  return current;
}

function helpCandidateNames(help: string): Set<string> {
  const candidates = new Set<string>();
  let section: 'options' | 'commands' | undefined;
  for (const line of help.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === 'Options:') {
      section = 'options';
      continue;
    }
    if (trimmed === 'Commands:') {
      section = 'commands';
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent !== 2) continue;
    const body = line.trimStart();
    if (section === 'options' && body.startsWith('-')) {
      const flags = body.split(/\s{2,}/u)[0]!.split(/[<\[]/u)[0]!;
      for (const match of flags.matchAll(/-{1,2}[A-Za-z][A-Za-z0-9-]*/gu)) {
        candidates.add(match[0]);
      }
      continue;
    }
    if (section === 'commands') {
      const match = /^([a-z][a-z0-9-]*)(?:\s|$)/u.exec(body);
      if (match && match[1] !== 'help') candidates.add(match[1]!);
    }
  }
  return candidates;
}

function walk(node: CompletionNode, visit: (node: CompletionNode) => void): void {
  visit(node);
  for (const child of node.subcommands) walk(child, visit);
}

function optionNames(node: CompletionNode): Set<string> {
  return new Set(node.options.flatMap((option) => option.names));
}

describe('shell completion parity', () => {
  it('derives every domain and leaf candidate set from runtime help', () => {
    const tree = buildCompletionTree({ researchEnabled: true });
    walk(tree, (node) => {
      if (node.path.length === 0) return;
      const help = runtimeCommand(node.path).helpInformation();
      expect(new Set(getCompletionCandidates(node)), node.path.join(' ')).toEqual(
        helpCandidateNames(help)
      );
    });
  });

  it('matches the root option set and keeps every root help scope completable', () => {
    const tree = buildCompletionTree({ researchEnabled: true });
    const rootHelp = program.helpInformation();
    expect(optionNames(tree)).toEqual(
      new Set([...helpCandidateNames(rootHelp)].filter((name) => name.startsWith('-')))
    );

    for (const scope of COMMAND_REGISTRY.scopes) {
      if (scope.scopeKind === 'tool') {
        for (const verb of scope.verbs) {
          expect(rootHelp, `${scope.name} ${verb.name}`).toMatch(
            new RegExp(`^  ${verb.name} .+$`, 'mu')
          );
          expect(findCompletionNode(tree, [verb.name]), verb.name).toBeDefined();
        }
        continue;
      }
      const line = rootHelp.match(new RegExp(`^  ${scope.name} .+$`, 'mu'))?.[0];
      expect(line, scope.name).toBeDefined();
      for (const verb of scope.verbs) {
        const candidate =
          findCompletionNode(tree, [scope.name, verb.name]) ??
          findCompletionNode(tree, [verb.name]);
        expect(candidate, `${scope.name} ${verb.name}`).toBeDefined();
      }
    }
  });

  it('omits Research by default and includes it when enabled', () => {
    const defaultTree = buildCompletionTree();
    expect(findCompletionNode(defaultTree, ['research'])).toBeUndefined();
    expect(getCompletionCandidates(defaultTree)).not.toContain('research');

    const enabledTree = buildCompletionTree({ researchEnabled: true });
    const research = findCompletionNode(enabledTree, ['research']);
    expect(research).toBeDefined();
    expect(getCompletionCandidates(research!)).toEqual(
      expect.arrayContaining(['diagnostics', 'query', '--help'])
    );
  });

  it('renders bash, zsh, and fish scripts without hidden Research commands', () => {
    const markers: Record<CompletionShell, string[]> = {
      bash: ['_tspec_complete', 'complete -F _tspec_complete tspec'],
      zsh: ['#compdef tspec', 'compdef _tspec tspec'],
      fish: ['__tspec_complete', "complete -c tspec -f -a '(__tspec_complete)'"],
    };
    for (const shell of ['bash', 'zsh', 'fish'] as const) {
      const script = generateCompletionScript(shell);
      for (const marker of markers[shell]) expect(script).toContain(marker);
      expect(script).toContain('--change');
      expect(script).toContain('submit');
      expect(script).not.toMatch(/\bresearch\b/u);
      expect(generateCompletionScript(shell, { researchEnabled: true })).toMatch(
        /\bresearch\b/u
      );
    }
  });

  it('reflects added and retired commands from the supplied command registry', () => {
    const tree = COMMAND_REGISTRY.commands.find(
      (command) => command.path.join(' ') === 'task tree'
    );
    if (!tree) throw new Error('task tree must be registered');
    const registry: CommandRegistry = {
      scopes: COMMAND_REGISTRY.scopes,
      commands: [
        ...COMMAND_REGISTRY.commands.filter(
          (command) => command.path.join(' ') !== 'task tree'
        ),
        {
          ...tree,
          path: ['task', 'alpha'],
          description: 'Synthetic completion parity command',
          code: 'task_alpha_command',
        },
      ],
    };
    const completion = buildCompletionTree({}, registry);
    expect(findCompletionNode(completion, ['task', 'alpha'])).toBeDefined();
    expect(findCompletionNode(completion, ['task', 'tree'])).toBeUndefined();
  });
});
