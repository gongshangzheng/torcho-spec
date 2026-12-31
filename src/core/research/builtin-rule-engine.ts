import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_KERNEL_ENGINE_VERSION,
  DEFAULT_KERNEL_ENGINE,
  LEAN_KERNEL_CONTRACT_VERSION,
  LeanKernelRequestSchema,
  PINNED_LEAN_TOOLCHAIN,
  PINNED_LEAN_VERSION,
  buildKernelRequest,
  failClosedEngineResponse,
  validateKernelRequest,
  type LeanKernelRequest,
  type LeanKernelResponse,
  type LeanKernelSnapshotPayload,
} from './lean-kernel-contract.js';

type OptionalExternalEngine = 'lean' | 'datalog';

export interface EvaluateKernelOptions {
  expectedAxiomListHash?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

const BUILTIN_ARTIFACT_HASH = createHash('sha256')
  .update(BUILTIN_KERNEL_ENGINE_VERSION)
  .digest('hex');

const LEAN_POSIX_INSTALL_CMD = `curl --proto '=https' --tlsv1.2 -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --no-modify-path --default-toolchain ${PINNED_LEAN_TOOLCHAIN}`;

export type BuiltInSnapshotInput = Omit<
  LeanKernelSnapshotPayload,
  'contract_version' | 'engine' | 'engine_version' | 'deployment_manifest'
>;

export function buildBuiltInKernelRequest(input: BuiltInSnapshotInput): LeanKernelRequest {
  return buildKernelRequest({
    ...input,
    contract_version: LEAN_KERNEL_CONTRACT_VERSION,
    engine: DEFAULT_KERNEL_ENGINE,
    engine_version: BUILTIN_KERNEL_ENGINE_VERSION,
    deployment_manifest: {
      manifest_id: `${DEFAULT_KERNEL_ENGINE}-${BUILTIN_KERNEL_ENGINE_VERSION}`,
      engine: DEFAULT_KERNEL_ENGINE,
      engine_version: BUILTIN_KERNEL_ENGINE_VERSION,
      ruleset_hash: input.ruleset_hash,
      artifact_hash: BUILTIN_ARTIFACT_HASH,
    },
  });
}

export function formatOptionalEngineInstallInstructions(
  engine: OptionalExternalEngine,
  platform: NodeJS.Platform = process.platform
): string {
  if (engine === 'lean') {
    if (platform === 'win32') {
      return `Install pinned Lean toolchain ${PINNED_LEAN_TOOLCHAIN} on Windows via elan-init.ps1 into %USERPROFILE%\\.elan\\bin, then run: elan toolchain install ${PINNED_LEAN_TOOLCHAIN}`;
    }
    return `Install pinned Lean toolchain ${PINNED_LEAN_TOOLCHAIN} via elan: ${LEAN_POSIX_INSTALL_CMD} (or brew install elan-init && elan toolchain install ${PINNED_LEAN_TOOLCHAIN})`;
  }
  if (platform === 'win32') {
    return 'Datalog candidate selection remains undecided; install your chosen pinned Datalog runtime (e.g. souffle) and place it on PATH, or omit engine to use builtin-ts.';
  }
  return 'Datalog candidate selection remains undecided; install your chosen pinned Datalog runtime (e.g. brew install souffle on macOS) and place it on PATH, or omit engine to use builtin-ts.';
}

function getSearchDirs(
  engine: OptionalExternalEngine,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): string[] {
  const sep = platform === 'win32' ? ';' : ':';
  const rawPath = env.PATH ?? env.Path ?? '';
  const dirs = rawPath.split(sep).filter((entry) => entry.length > 0);
  if (engine === 'lean') {
    const home = platform === 'win32' ? env.USERPROFILE : env.HOME;
    if (home) {
      const pathMod = platform === 'win32' ? path.win32 : path.posix;
      dirs.push(pathMod.join(home, '.elan', 'bin'));
    }
  }
  return dirs;
}

function findExecutable(
  name: string,
  dirs: readonly string[],
  platform: NodeJS.Platform
): string | undefined {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const candidateNames = platform === 'win32' ? [`${name}.exe`, name] : [name];
  for (const dir of dirs) {
    for (const candidateName of candidateNames) {
      const candidatePath = pathMod.join(dir, candidateName);
      try {
        if (platform === 'win32') {
          if (existsSync(candidatePath)) return candidatePath;
        } else {
          accessSync(candidatePath, constants.X_OK);
          return candidatePath;
        }
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

function extractLeanVersion(output: string): string | undefined {
  const match = /\bversion\s+(\d+\.\d+\.\d+)\b/i.exec(output);
  return match?.[1];
}

function checkOptionalEngine(
  engine: OptionalExternalEngine,
  request: LeanKernelRequest,
  options: EvaluateKernelOptions
): LeanKernelResponse {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const searchDirs = getSearchDirs(engine, platform, env);
  const requiredBins = engine === 'lean' ? ['lean', 'lake'] : ['souffle'];
  const found = new Map<string, string>();
  const missing: string[] = [];

  for (const bin of requiredBins) {
    const resolved = findExecutable(bin, searchDirs, platform);
    if (resolved) found.set(bin, resolved);
    else missing.push(bin);
  }

  const installHelp = formatOptionalEngineInstallInstructions(engine, platform);
  if (missing.length > 0) {
    return failClosedEngineResponse(
      request.engine_version,
      'engine_unavailable',
      `optional backend '${engine}' missing required binaries (${missing.join(', ')}) for version '${request.engine_version}'. ${installHelp}`,
      { axioms: request.axioms }
    );
  }

  if (engine === 'lean') {
    const leanBin = found.get('lean')!;
    let detectedOutput: string;
    try {
      detectedOutput = execFileSync(leanBin, ['--version'], {
        encoding: 'utf8',
        timeout: request.options.timeout_ms,
        env,
      }).trim();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return failClosedEngineResponse(
        request.engine_version,
        'engine_crashed',
        `failed to execute '${leanBin} --version': ${detail}`,
        { axioms: request.axioms }
      );
    }
    const detectedVersion = extractLeanVersion(detectedOutput);
    const expectedVersion = request.engine_version || PINNED_LEAN_VERSION;
    if (detectedVersion !== expectedVersion) {
      return failClosedEngineResponse(
        request.engine_version,
        'engine_version_mismatch',
        `lean version mismatch: detected '${detectedVersion ?? detectedOutput}', expected '${expectedVersion}' (${PINNED_LEAN_TOOLCHAIN}). ${installHelp}`,
        { axioms: request.axioms }
      );
    }
  }

  return failClosedEngineResponse(
    request.engine_version,
    'engine_unavailable',
    `optional external adapter execution for '${engine}@${request.engine_version}' is not wired in this build; use default engine '${DEFAULT_KERNEL_ENGINE}' instead of silent fallback`,
    { axioms: request.axioms }
  );
}

export function evaluateKernelRequest(
  raw: unknown,
  options: EvaluateKernelOptions = {}
): LeanKernelResponse {
  const startedAt = Date.now();
  const parsed = LeanKernelRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return validateKernelRequest(raw, {
      expectedAxiomListHash: options.expectedAxiomListHash,
    });
  }

  const request = parsed.data;
  if (request.engine === DEFAULT_KERNEL_ENGINE) {
    if (request.engine_version !== BUILTIN_KERNEL_ENGINE_VERSION) {
      return failClosedEngineResponse(
        request.engine_version,
        'engine_version_mismatch',
        `built-in engine version mismatch: got '${request.engine_version}', expected '${BUILTIN_KERNEL_ENGINE_VERSION}'`,
        { axioms: request.axioms, elapsedMs: Date.now() - startedAt }
      );
    }
    return validateKernelRequest(request, {
      expectedAxiomListHash: options.expectedAxiomListHash,
    });
  }

  return checkOptionalEngine(request.engine, request, options);
}
