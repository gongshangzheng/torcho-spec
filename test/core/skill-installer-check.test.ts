import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import {
  checkInstalledSkills,
  expectedSkillFiles,
  type SkillCheckResult,
} from '../../src/core/skill-installer.js';
import { runCLI } from '../helpers/run-cli.js';
import { cleanupTempPath } from '../helpers/temp-cleanup.js';

const require = createRequire(import.meta.url);
const { version } = require('../../package.json') as { version: string };

function hashDirectoryTree(root: string): string {
  const hash = createHash('sha256');
  const walk = (current: string, rel: string): void => {
    const entries = fs
      .readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        hash.update(`D:${relPath}\n`);
        walk(fullPath, relPath);
      } else if (entry.isSymbolicLink()) {
        hash.update(`L:${relPath}:${fs.readlinkSync(fullPath)}\n`);
      } else if (entry.isFile()) {
        const bytes = fs.readFileSync(fullPath);
        hash.update(`F:${relPath}:${bytes.length}:`);
        hash.update(bytes);
        hash.update('\n');
      }
    }
  };
  if (fs.existsSync(root)) walk(root, '');
  return hash.digest('hex');
}

function writeExpectedSkills(baseDir: string): void {
  const expected = expectedSkillFiles(version);
  for (const [skillName, files] of expected) {
    for (const [relPath, text] of files) {
      const filePath = path.join(baseDir, skillName, relPath);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, text, 'utf8');
    }
  }
}

describe('read-only skill install check', () => {
  let tempDir: string;
  let projectDir: string;
  let homeDir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    tempDir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), 'tspec-skill-check-'))
    );
    projectDir = path.join(tempDir, 'project');
    homeDir = path.join(tempDir, 'home');
    fs.mkdirSync(path.join(projectDir, 'tspec'), { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });
    env = {
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_DATA_HOME: path.join(tempDir, 'xdg-data'),
      XDG_CONFIG_HOME: path.join(tempDir, 'xdg-config'),
      TSPEC_TELEMETRY: '0',
      OPEN_SPEC_INTERACTIVE: '0',
    };
  });

  afterEach(() => {
    cleanupTempPath(tempDir);
  });

  it('passes read-only check for byte-identical project and global installs without mutating directories', async () => {
    const projectSkillsDir = path.join(projectDir, '.agents', 'skills');
    const globalSkillsDir = path.join(homeDir, '.agents', 'skills');
    writeExpectedSkills(projectSkillsDir);
    writeExpectedSkills(globalSkillsDir);
    const beforeProject = hashDirectoryTree(projectSkillsDir);
    const beforeGlobal = hashDirectoryTree(globalSkillsDir);

    const direct = await checkInstalledSkills({
      version,
      targets: [
        { scope: 'project', directory: projectSkillsDir },
        { scope: 'global', directory: globalSkillsDir },
      ],
    });
    expect(direct.ok).toBe(true);
    expect(direct.unexpected_files).toEqual([]);
    expect(direct.targets).toHaveLength(2);
    expect(direct.targets.every((target) => target.ok)).toBe(true);

    const cli = await runCLI(['update', '--check', '--json', projectDir], {
      cwd: projectDir,
      env,
    });
    expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
    expect(cli.stderr).toBe('');
    const payload = JSON.parse(cli.stdout) as SkillCheckResult;
    expect(payload.ok).toBe(true);
    expect(payload.unexpected_files).toEqual([]);

    expect(hashDirectoryTree(projectSkillsDir)).toBe(beforeProject);
    expect(hashDirectoryTree(globalSkillsDir)).toBe(beforeGlobal);
  }, 30_000);

  it('reports missing files, changed content, and unexpected files without modifying disk', async () => {
    const projectSkillsDir = path.join(projectDir, '.agents', 'skills');
    const expected = expectedSkillFiles(version);
    const [firstSkillName, firstFiles] = [...expected.entries()][0]!;
    const firstFileList = [...firstFiles.keys()];
    writeExpectedSkills(projectSkillsDir);

    const skillDir = path.join(projectSkillsDir, firstSkillName);
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    fs.writeFileSync(skillMdPath, `${fs.readFileSync(skillMdPath, 'utf8')}\n# drift\n`, 'utf8');

    const extraPath = path.join(skillDir, 'extra-notes.md');
    fs.writeFileSync(extraPath, 'unmanaged file\n', 'utf8');

    const danglingPath = path.join(skillDir, 'dangling-link.md');
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(tempDir, 'does-not-exist.md'), danglingPath);
    }

    const removedFile = firstFileList.find((relPath) => relPath !== 'SKILL.md');
    if (removedFile) {
      fs.rmSync(path.join(skillDir, removedFile));
    }

    const beforeHash = hashDirectoryTree(projectSkillsDir);
    const cli = await runCLI(['update', '--check', '--json', projectDir], {
      cwd: projectDir,
      env,
    });
    expect(cli.exitCode).toBe(1);
    expect(cli.stderr).toBe('');
    const payload = JSON.parse(cli.stdout) as SkillCheckResult;
    expect(payload.ok).toBe(false);

    const projectTarget = payload.targets.find((target) => target.scope === 'project');
    expect(projectTarget?.ok).toBe(false);
    const skillEntry = projectTarget?.skills.find((entry) => entry.skill === firstSkillName);
    expect(skillEntry?.files.find((file) => file.path === 'SKILL.md')?.status).toBe('changed');
    if (removedFile) {
      expect(skillEntry?.files.find((file) => file.path === removedFile)?.status).toBe('missing');
    }
    expect(skillEntry?.unexpected_files).toContain('extra-notes.md');
    if (process.platform !== 'win32') {
      expect(skillEntry?.unexpected_files).toContain('dangling-link.md');
    }
    expect(payload.unexpected_files.some((item) => item.endsWith('extra-notes.md'))).toBe(true);
    expect(hashDirectoryTree(projectSkillsDir)).toBe(beforeHash);
  }, 30_000);

  it('rejects missing installs and conflicting flags with non-zero exit', async () => {
    const emptyCli = await runCLI(['update', '--check', '--json', projectDir], {
      cwd: projectDir,
      env,
    });
    expect(emptyCli.exitCode).toBe(1);
    const emptyPayload = JSON.parse(emptyCli.stdout) as SkillCheckResult;
    expect(emptyPayload.ok).toBe(false);
    expect(
      emptyPayload.targets[0]?.skills[0]?.files.every((file) => file.status === 'missing')
    ).toBe(true);

    for (const conflictFlag of ['--force', '--dry-run']) {
      const conflict = await runCLI(['update', '--check', conflictFlag, '--json', projectDir], {
        cwd: projectDir,
        env,
      });
      expect(conflict.exitCode).toBe(1);
      expect(conflict.stderr).toBe('');
      const parsed = JSON.parse(conflict.stdout) as { status: Array<{ code: string }> };
      expect(parsed.status[0]?.code).toBe('invalid_argument');
    }
  }, 30_000);
});
