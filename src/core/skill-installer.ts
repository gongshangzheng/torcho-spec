import { installSkills, removeSkills } from 'skills';
import { parse, stringify } from 'yaml';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transformToSharedSkillReferences } from '../utils/command-references.js';
import { generateSkillFiles, getSkillTemplates, stripVolatileFrontmatter } from './shared/skill-generation.js';

export type SkillScope = 'global' | 'project';

export type SkillCheckFileStatus = 'present' | 'missing' | 'changed';

export interface SkillCheckFileEntry {
  readonly path: string;
  readonly status: SkillCheckFileStatus;
}

export interface SkillCheckEntry {
  readonly skill: string;
  readonly files: readonly SkillCheckFileEntry[];
  readonly unexpected_files: readonly string[];
}

export interface SkillCheckTarget {
  readonly scope: SkillScope;
  readonly directory: string;
  readonly toolId?: string;
}

export interface SkillCheckTargetResult {
  readonly scope: SkillScope;
  readonly directory: string;
  readonly ok: boolean;
  readonly skills: readonly SkillCheckEntry[];
  readonly unexpected_files: readonly string[];
}

export interface SkillCheckResult {
  readonly ok: boolean;
  readonly version: string;
  readonly targets: readonly SkillCheckTargetResult[];
  readonly unexpected_files: readonly string[];
}

const allFiles = new Map<string, Map<string, Map<string, string>>>();
/** Every file of each skill this release installs, by skill and then by path inside the skill's folder. */
export function expectedSkillFiles(version: string, workflows?: readonly string[]) {
  if (!workflows && allFiles.has(version)) return allFiles.get(version)!;
  const files = new Map(getSkillTemplates(workflows).map(({ template, dirName }) => [
    dirName,
    new Map([...generateSkillFiles(template, version, transformToSharedSkillReferences)]
      .map(([file, text]) => [file, stripVolatileFrontmatter(text)])),
  ]));
  if (!workflows) allFiles.set(version, files);
  return files;
}

/** Each skill's SKILL.md: what an install is compared with to tell whether it is current. */
export function expectedSkillContents(version: string, workflows?: readonly string[]) {
  return new Map([...expectedSkillFiles(version, workflows)].map(([name, files]) => [name, files.get('SKILL.md')!]));
}

/** Vercel writes Eve a copy with only the frontmatter its agent reads. */
export function projectSkillText(toolId: string, shared: string): string {
  if (toolId !== 'eve') return shared;
  const header = shared.match(/^---\n([\s\S]*?)\n---\n\n?/);
  if (!header) return shared;
  const fields = parse(header[1]);
  delete fields['allowed-tools'];
  return `---\n${stringify(fields)}---\n${shared.slice(header[0].length)}`;
}

type Targets = { scope: SkillScope; cwd?: string; agents: readonly string[] };

/** The hash GitHub reports for a skill folder holding these files (paths inside the folder). */
function skillFolderHash(files: ReadonlyMap<string, string>): string {
  const gitObject = (type: string, body: Buffer) =>
    createHash('sha1').update(`${type} ${body.length}\0`).update(body).digest();
  const tree = (entries: [string, string][]): Buffer => {
    const blobs = new Map<string, Buffer>();
    const dirs = new Map<string, [string, string][]>();
    for (const [file, text] of entries) {
      const [head, ...rest] = file.split('/');
      if (rest.length) dirs.set(head, [...(dirs.get(head) ?? []), [rest.join('/'), text]]);
      else blobs.set(head, gitObject('blob', Buffer.from(text)));
    }
    // Git sorts a folder as if its name ended in `/`.
    const rows = [
      ...[...blobs].map(([name, sha]) => ({ key: name, row: Buffer.concat([Buffer.from(`100644 ${name}\0`), sha]) })),
      ...[...dirs].map(([name, sub]) => ({ key: `${name}/`, row: Buffer.concat([Buffer.from(`40000 ${name}\0`), tree(sub)]) })),
    ].sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
    return gitObject('tree', Buffer.concat(rows.map(r => r.row)));
  };
  return tree([...files]).toString('hex');
}

/**
 * Records global skills in the `skills` package's lock file as coming from this
 * release's GitHub tag, which holds the same text, so `npx skills update -g`,
 * `list` and `remove` treat them like any skill installed from GitHub.
 */
async function recordGlobalSkills(names: readonly string[], expected: ReadonlyMap<string, ReadonlyMap<string, string>>, version: string): Promise<void> {
  if (!names.length) return;
  const stateHome = process.env.XDG_STATE_HOME;
  const lockPath = stateHome
    ? path.join(stateHome, 'skills', '.skill-lock.json')
    : path.join(os.homedir(), '.agents', '.skill-lock.json');
  // The package starts over from a lock file it can't read or an older version of it.
  let lock: { version: number; skills: Record<string, Record<string, unknown>>; dismissed?: unknown } = { version: 3, skills: {}, dismissed: {} };
  try {
    const saved = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    if (typeof saved.version === 'number' && saved.version >= 3 && saved.skills) lock = saved;
  } catch {
    // Nothing usable there yet.
  }
  const now = new Date().toISOString();
  for (const name of names) {
    lock.skills[name] = {
      source: 'gongshangzheng/torcho-spec',
      sourceType: 'github',
      sourceUrl: 'https://github.com/gongshangzheng/torcho-spec.git',
      ref: `v${version}`,
      skillPath: `skills/${name}/SKILL.md`,
      skillFolderHash: skillFolderHash(expected.get(name)!),
      installedAt: lock.skills[name]?.installedAt ?? now,
      updatedAt: now,
    };
  }
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  await fs.writeFile(lockPath, JSON.stringify(lock, null, 2));
}

export async function installReleaseSkills(targets: Targets, names: string[], version: string): Promise<Map<string, Error>> {
  const failures = new Map<string, Error>();
  if (!names.length) return failures;
  const expected = expectedSkillFiles(version);
  // The skills ship inside this package, so installing them needs no network
  // and always gives the text of the version that is installed.
  // Absolute, or the installer reads a relative TMPDIR as a GitHub owner/repo.
  const source = path.resolve(await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-skills-')));
  let result: Awaited<ReturnType<typeof installSkills>>;
  try {
    for (const name of names) {
      for (const [file, text] of expected.get(name)!) {
        const target = path.join(source, 'skills', name, file);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, text);
      }
    }
    result = await installSkills(source, {
      ...targets,
      skills: names,
      telemetry: false,
      lockfile: false,
      // Git cannot carry a Windows junction into a teammate's checkout.
      mode: targets.scope === 'project' && process.platform === 'win32' ? 'copy' : 'auto',
    });
  } finally {
    await fs.rm(source, { recursive: true, force: true }).catch(() => undefined);
  }
  if (targets.scope === 'global') {
    await recordGlobalSkills([...new Set(result.installed.map(entry => entry.skill))], expected, version);
  }
  const matches = async (dir: string, name: string) => {
    for (const [file, text] of expected.get(name) ?? []) {
      const found = await fs.readFile(path.join(dir, file), 'utf8').catch(() => undefined);
      if (found?.replaceAll('\r\n', '\n') !== text) return false;
    }
    return true;
  };
  for (const failure of result.failed) failures.set(failure.agent, new Error(failure.message));
  for (const skip of result.skipped) failures.set(skip.agent, new Error(`${skip.agent} skipped ${skip.skill}: ${skip.reason}`));
  for (const agent of targets.agents) {
    if (failures.has(agent)) continue;
    for (const name of names) {
      const entry = result.installed.find(target => target.agent === agent && target.skill === name);
      if (entry && targets.scope === 'project') continue;
      if (entry && await matches(entry.path, name)) continue;
      failures.set(agent, new Error(`${agent} did not install ${name}`));
      break;
    }
  }
  return failures;
}

export async function removeManagedSkills(targets: Targets, names: string[]): Promise<void> {
  if (!names.length) return;
  const result = await removeSkills(names, { ...targets, telemetry: false, lockfile: targets.scope === 'global' });
  if (result.failed.length) throw new Error(result.failed.map(failure => failure.message).join('\n'));
}

async function listActualSkillEntries(skillDir: string, prefix = ''): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(skillDir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
  const found: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fullPath = path.join(skillDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...await listActualSkillEntries(fullPath, relPath));
    } else {
      found.push(relPath);
    }
  }
  return found;
}

async function checkSkillFileStatus(filePath: string, expectedText: string): Promise<SkillCheckFileStatus> {
  let stats;
  try {
    stats = await fs.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
  if (stats.isSymbolicLink()) {
    try {
      const targetStats = await fs.stat(filePath);
      if (!targetStats.isFile()) return 'missing';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      throw error;
    }
  } else if (!stats.isFile()) {
    return 'missing';
  }
  const actual = await fs.readFile(filePath);
  return actual.equals(Buffer.from(expectedText, 'utf8')) ? 'present' : 'changed';
}

export async function checkInstalledSkills(options: {
  version: string;
  targets: readonly SkillCheckTarget[];
  workflows?: readonly string[];
}): Promise<SkillCheckResult> {
  const expected = expectedSkillFiles(options.version, options.workflows);
  const targets: SkillCheckTargetResult[] = [];
  const allUnexpected: string[] = [];

  for (const target of options.targets) {
    const skills: SkillCheckEntry[] = [];
    const targetUnexpected: string[] = [];
    for (const [skillName, expectedFiles] of expected) {
      const skillDir = path.join(target.directory, skillName);
      const files: SkillCheckFileEntry[] = [];
      for (const [relPath, rawExpected] of expectedFiles) {
        const expectedText =
          target.toolId && relPath === 'SKILL.md'
            ? projectSkillText(target.toolId, rawExpected)
            : rawExpected;
        files.push({
          path: relPath,
          status: await checkSkillFileStatus(path.join(skillDir, relPath), expectedText),
        });
      }
      const unexpected = (await listActualSkillEntries(skillDir)).filter(
        (relPath) => !expectedFiles.has(relPath)
      );
      for (const relPath of unexpected) {
        const qualified = `${skillName}/${relPath}`;
        targetUnexpected.push(qualified);
        allUnexpected.push(path.join(target.directory, skillName, relPath));
      }
      skills.push({ skill: skillName, files, unexpected_files: unexpected });
    }
    const ok = skills.every(
      (entry) =>
        entry.files.every((file) => file.status === 'present') &&
        entry.unexpected_files.length === 0
    );
    targets.push({
      scope: target.scope,
      directory: target.directory,
      ok,
      skills,
      unexpected_files: targetUnexpected,
    });
  }

  return {
    ok: targets.every((target) => target.ok),
    version: options.version,
    targets,
    unexpected_files: allUnexpected,
  };
}

export function formatSkillCheckReport(result: SkillCheckResult): string {
  if (result.targets.length === 0) {
    return `No installed skill directories found to check (v${result.version}).`;
  }
  const lines: string[] = [];
  for (const target of result.targets) {
    lines.push(`${target.ok ? '✓' : '✗'} [${target.scope}] ${target.directory}`);
    for (const skill of target.skills) {
      for (const file of skill.files) {
        if (file.status !== 'present') {
          lines.push(`  - ${skill.skill}/${file.path}: ${file.status}`);
        }
      }
      for (const extra of skill.unexpected_files) {
        lines.push(`  - ${skill.skill}/${extra}: unexpected`);
      }
    }
  }
  return lines.join('\n');
}
