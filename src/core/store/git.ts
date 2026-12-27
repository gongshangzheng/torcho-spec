import { execFile } from 'node:child_process';
import * as nodeFs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';

const fs = nodeFs.promises;
const rawExecFileAsync = promisify(execFile);

/**
 * Bounds every read-only git probe. Without a timeout a wedged network mount, an
 * fsmonitor daemon, or a credential/GPG prompt hangs the CLI forever; without a
 * raised maxBuffer a very large dirty tree makes `git status --porcelain` throw
 * ENOBUFS, which the probes below would otherwise report as "no git facts".
 * A probe writes nothing, so a hard kill is safe.
 */
export const GIT_EXEC_OPTIONS = {
  encoding: 'utf8',
  timeout: 15_000,
  killSignal: 'SIGKILL',
  maxBuffer: 16 * 1024 * 1024,
} as const;

/**
 * Writes get their own bounds, and deliberately NOT SIGKILL: git traps SIGTERM
 * to remove `.git/index.lock` on its way out, and a signal it cannot catch
 * leaves that lock behind - every later git command in the user's store then
 * fails with "Another git process seems to be running", including the
 * best-effort unstage below. The timeout is also far longer, because a signed
 * commit can legitimately sit waiting on pinentry or a hardware key.
 */
export const GIT_WRITE_EXEC_OPTIONS = {
  encoding: 'utf8',
  timeout: 120_000,
  maxBuffer: 16 * 1024 * 1024,
} as const;

function execFileAsync(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ stdout: string; stderr: string }> {
  return rawExecFileAsync(file, args, { ...GIT_EXEC_OPTIONS, ...options });
}

/**
 * Git mechanics for stores: repository detection and the read-only facts
 * doctor reports. Nothing here clones, pulls, pushes, or syncs.
 */

export async function isGitRepositoryAtRoot(storeRoot: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.join(storeRoot, '.git'));
    return stat.isDirectory() || stat.isFile();
  } catch {
    return false;
  }
}

/**
 * A probe that hit a resource limit rather than an ordinary Git answer: the
 * command was killed by the timeout above, or its output exceeded maxBuffer.
 * Both produce the same `null` as "not a repository", so without this the CLI
 * would quietly stop reporting facts it is capable of reporting.
 */
export function isProbeResourceFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, killed, signal } = error as {
    code?: number | string;
    killed?: boolean;
    signal?: string | null;
  };
  return (
    code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ||
    code === 'ETIMEDOUT' ||
    (killed === true && signal === 'SIGKILL')
  );
}

async function gitProbe(
  storeRoot: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv } = {}
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', storeRoot, ...args], options);
    return stdout;
  } catch (error) {
    // "git is absent" and "this is not a repository" are expected answers and
    // stay silent; a probe that timed out or overflowed its buffer is a
    // degraded result the user should know about, since callers cannot tell
    // the two apart from the null alone.
    if (isProbeResourceFailure(error)) {
      process.emitWarning(
        `git ${args.join(' ')} did not complete in ${storeRoot}; store Git facts are unavailable for this run.`,
        'OpenSpecGitProbeWarning'
      );
    }
    return null;
  }
}

export async function gitHasUncommittedChanges(storeRoot: string): Promise<boolean | null> {
  const stdout = await gitProbe(storeRoot, ['status', '--porcelain']);
  return stdout === null ? null : stdout.trim().length > 0;
}

/**
 * Env vars that point git at a repository other than the one `-C` names.
 * Git sets some of them for hooks, so a CLI run from a hook inherits them.
 */
export const GIT_REPO_LOCATION_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
] as const;

/** A copy of `env` without {@link GIT_REPO_LOCATION_ENV_VARS}. */
export function envWithoutGitRepoLocation(
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const clean = { ...env };
  for (const key of GIT_REPO_LOCATION_ENV_VARS) {
    delete clean[key];
  }
  return clean;
}

/**
 * The configured origin URL, read from local Git config only — never a
 * network touch. Null when there is no repository or no origin. Inherited
 * repository-location vars are dropped so the answer is always about
 * `storeRoot`: root selection runs this from wherever the CLI started,
 * including inside another repository's git hook.
 */
export async function gitOriginUrl(storeRoot: string): Promise<string | null> {
  const stdout = await gitProbe(storeRoot, ['remote', 'get-url', 'origin'], {
    env: envWithoutGitRepoLocation(),
  });
  const url = stdout?.trim();
  return url ? url : null;
}

/**
 * The repository name from an origin URL, with no host or `.git` suffix.
 * Handles the three common remote spellings:
 *
 * - `git@github.com:user/repo.git`
 * - `https://github.com/user/repo.git`
 * - `ssh://git@github.com/user/repo.git`
 *
 * Returns the last path segment, or `null` when the URL has no parseable name.
 */
export function repoNameFromGitUrl(url: string): string | null {
  const cleaned = url.trim().replace(/\.git\/?$/i, '');
  let path: string | null = null;

  // URL-like: scheme://host[/user/repo]. The `://` is required, so scp-like
  // `git@host:user/repo` (no scheme) never matches this branch.
  const urlLike = cleaned.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]+(?:\/(.*))?$/i);
  if (urlLike) {
    path = urlLike[1] ?? null;
  } else {
    // scp-like: git@host:user/repo
    const scpLike = cleaned.match(/^(?:[\w.-]+@)?[\w.-]+:(.+)$/);
    path = scpLike ? scpLike[1] : null;
  }

  if (!path) return null;
  const segments = path.split('/').filter(Boolean);
  const last = segments[segments.length - 1];
  return last && last !== '.' && last !== '..' ? last : null;
}

export interface GitTrackingDrift {
  ahead: number;
  behind: number;
}

/**
 * Ahead/behind counts of HEAD against its configured upstream tracking
 * ref, read from local refs only — no fetch, no network. The comparison
 * is therefore against the current local upstream ref (typically last
 * updated by fetch, but it may be a local branch), not the live remote.
 * Null when there is no repository, no upstream, a detached HEAD, or Git
 * is unavailable: the absence of a comparison is not drift.
 */
export async function gitTrackingDrift(storeRoot: string): Promise<GitTrackingDrift | null> {
  const stdout = await gitProbe(storeRoot, [
    'rev-list',
    '--left-right',
    '--count',
    '@{upstream}...HEAD',
  ]);
  if (stdout === null) return null;
  const match = stdout.trim().match(/^(\d+)\s+(\d+)$/);
  if (!match) return null;
  // `--left-right` orders the counts by side of the `...`: left is @{upstream}
  // (commits we lack = behind), right is HEAD (commits upstream lacks = ahead).
  return { behind: Number(match[1]), ahead: Number(match[2]) };
}
