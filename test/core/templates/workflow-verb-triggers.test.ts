import { Command, Help } from 'commander';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { program } from '../../../src/cli/index.js';
import { TSPEC_SKILL_NAME } from '../../../src/core/config.js';
import { ALL_WORKFLOWS } from '../../../src/core/profiles.js';
import {
  generateSkillContent,
  getSkillTemplates,
} from '../../../src/core/shared/skill-generation.js';

function collectCommandNames(command: Command, into = new Set<string>()): Set<string> {
  const visible = new Set(new Help().visibleCommands(command));
  for (const sub of command.commands) {
    if (!visible.has(sub) && (ALL_WORKFLOWS as readonly string[]).includes(sub.name())) continue;
    into.add(sub.name());
    for (const alias of sub.aliases()) into.add(alias);
    collectCommandNames(sub, into);
  }
  return into;
}

function claimedPhrases(description: string): string[] {
  return [...description.matchAll(/(["`])((?:tspec|openspec|opsx) [^"`]+)\1/gi)].map(m =>
    m[2].toLowerCase()
  );
}

describe('single tspec skill contract', () => {
  it('ships only the single tspec router skill template', () => {
    const entries = getSkillTemplates();
    expect(entries).toHaveLength(1);
    expect(entries[0].workflowId).toBe('router');
    expect(entries[0].dirName).toBe(TSPEC_SKILL_NAME);
    expect(entries[0].template.name).toBe(TSPEC_SKILL_NAME);
  });

  it('does not append the generic "doing the work by hand" clause', () => {
    for (const entry of getSkillTemplates()) {
      expect(entry.template.description.toLowerCase()).not.toContain('doing the work by hand');
    }
  });

  it('sees the CLI commands registered outside the entrypoint', () => {
    const names = collectCommandNames(program);
    for (const known of ['init', 'update', 'archive', 'sync', 'fsm', 'decide']) {
      expect(names, `CLI command "${known}" is missing`).toContain(known);
    }
    expect(names).not.toContain('status');
    for (const delegated of [
      'spec',
      'change',
      'config',
      'schema',
      'doctor',
      'instructions',
      'task',
      'graph',
      'automation',
      'research',
    ]) {
      expect(names, `delegated CLI command "${delegated}" is missing`).toContain(delegated);
    }
  });

  it('ignores hidden workflow-verb hints but still guards every other command', () => {
    const cli = new Command('tspec');
    cli.command('explore', { hidden: true });
    cli.command('propose');
    cli.command('legacy-thing', { hidden: true });
    const names = collectCommandNames(cli);
    expect(names).not.toContain('explore');
    expect(names).toContain('propose');
    expect(names).toContain('legacy-thing');
  });

  it('never claims the bare `tspec update` CLI command', () => {
    for (const entry of getSkillTemplates()) {
      for (const phrase of claimedPhrases(entry.template.description)) {
        expect(phrase, `${entry.dirName} would shadow the tspec update CLI command`).not.toBe(
          'tspec update'
        );
      }
    }
  });

  it('keeps generated frontmatter parseable with the description intact', () => {
    for (const entry of getSkillTemplates()) {
      const content = generateSkillContent(entry.template, '1.0.0-test');
      const frontmatter = content.match(/^---\n([\s\S]*?)\n---\n/);
      expect(frontmatter, `${entry.dirName} has no frontmatter`).not.toBeNull();

      const parsed = parseYaml(frontmatter![1]) as Record<string, unknown>;
      expect(parsed.name).toBe(entry.template.name);
      expect(parsed.description).toBe(entry.template.description);
    }
  });
});
