import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import {
  RUNTIME_NODE_GRAPH_CONTRACT_VERSION,
  type RuntimeEdgeView,
  type RuntimeNodeGraphProjection,
  type RuntimeNodeView,
} from './research-graph-projection.js';

const DEFAULT_NODE_GRAPH_TIMEOUT_MS = 10_000;
const MAX_NODE_GRAPH_OUTPUT_BYTES = 8 * 1024 * 1024;

export interface CoreRuntimeNodeGraphRequest {
  readonly contractVersion: string;
  readonly worktreeRoot: string;
  readonly baselineRef: string;
  readonly authorizationRef: string;
  readonly nodeId?: string;
}

export interface CoreRuntimeNodeGraphCommand {
  readonly ended?: boolean;
  readonly termination_reason?: string;
  readonly exit_code?: number;
}

export interface CoreRuntimeNodeGraphNode {
  readonly node_uuid: string;
  readonly state: string;
  readonly node_kind?: string;
  readonly command?: CoreRuntimeNodeGraphCommand;
}

export interface CoreRuntimeNodeGraphEdge {
  readonly kind: string;
  readonly from_node_uuid: string;
  readonly to_node_uuid: string;
}

export interface CoreRuntimeNodeGraphResult {
  readonly root_node_uuids?: readonly string[];
  readonly selected_node_uuid?: string;
  readonly nodes: readonly CoreRuntimeNodeGraphNode[];
  readonly edges: readonly CoreRuntimeNodeGraphEdge[];
  readonly omitted_edge_count?: number;
}

export interface LoadCoreRuntimeNodeGraphOptions extends CoreRuntimeNodeGraphRequest {
  readonly executablePath?: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function isRequestValid(request: CoreRuntimeNodeGraphRequest): boolean {
  return (
    request.contractVersion === RUNTIME_NODE_GRAPH_CONTRACT_VERSION &&
    isNonEmptyString(request.worktreeRoot) &&
    isNonEmptyString(request.baselineRef) &&
    isNonEmptyString(request.authorizationRef) &&
    (request.nodeId === undefined || isNonEmptyString(request.nodeId))
  );
}

function parseCoreRuntimeNodeGraph(
  raw: unknown
): { nodes: CoreRuntimeNodeGraphNode[]; edges: CoreRuntimeNodeGraphEdge[] } | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return undefined;
  if (
    raw.root_node_uuids !== undefined &&
    (!Array.isArray(raw.root_node_uuids) || !raw.root_node_uuids.every(isNonEmptyString))
  ) {
    return undefined;
  }
  if (
    raw.omitted_edge_count !== undefined &&
    (typeof raw.omitted_edge_count !== 'number' ||
      !Number.isInteger(raw.omitted_edge_count) ||
      raw.omitted_edge_count < 0)
  ) {
    return undefined;
  }
  if (raw.selected_node_uuid !== undefined && !isNonEmptyString(raw.selected_node_uuid)) {
    return undefined;
  }

  const nodes: CoreRuntimeNodeGraphNode[] = [];
  const nodeIds = new Set<string>();
  for (const candidate of raw.nodes) {
    if (!isRecord(candidate)) return undefined;
    const { node_uuid, state, node_kind, command } = candidate;
    if (!isNonEmptyString(node_uuid) || !isNonEmptyString(state)) return undefined;
    if (nodeIds.has(node_uuid)) return undefined;
    nodeIds.add(node_uuid);
    if (node_kind !== undefined && !isNonEmptyString(node_kind)) return undefined;

    let parsedCommand: CoreRuntimeNodeGraphCommand | undefined;
    if (command !== undefined) {
      if (!isRecord(command)) return undefined;
      if (command.ended !== undefined && typeof command.ended !== 'boolean') return undefined;
      if (command.termination_reason !== undefined && !isNonEmptyString(command.termination_reason)) {
        return undefined;
      }
      if (
        command.exit_code !== undefined &&
        (typeof command.exit_code !== 'number' || !Number.isInteger(command.exit_code))
      ) {
        return undefined;
      }
      parsedCommand = {
        ...(command.ended !== undefined ? { ended: command.ended } : {}),
        ...(command.termination_reason !== undefined
          ? { termination_reason: command.termination_reason }
          : {}),
        ...(command.exit_code !== undefined ? { exit_code: command.exit_code } : {}),
      };
    }

    nodes.push({
      node_uuid,
      state,
      ...(node_kind !== undefined ? { node_kind } : {}),
      ...(parsedCommand !== undefined ? { command: parsedCommand } : {}),
    });
  }

  const edges: CoreRuntimeNodeGraphEdge[] = [];
  for (const candidate of raw.edges) {
    if (!isRecord(candidate)) return undefined;
    const { kind, from_node_uuid, to_node_uuid } = candidate;
    if (!isNonEmptyString(kind) || !isNonEmptyString(from_node_uuid) || !isNonEmptyString(to_node_uuid)) {
      return undefined;
    }
    if (!nodeIds.has(from_node_uuid) || !nodeIds.has(to_node_uuid)) return undefined;
    edges.push({ kind, from_node_uuid, to_node_uuid });
  }

  return { nodes, edges };
}

export function adaptCoreRuntimeNodeGraph(
  request: CoreRuntimeNodeGraphRequest,
  raw: unknown
): RuntimeNodeGraphProjection | undefined {
  if (!isRequestValid(request)) return undefined;
  const parsed = parseCoreRuntimeNodeGraph(raw);
  if (parsed === undefined) return undefined;

  const nodes: RuntimeNodeView[] = parsed.nodes.map((node) => ({
    id: node.node_uuid,
    state: node.state,
    ...(node.node_kind !== undefined ? { kind: node.node_kind } : {}),
    ...(node.command?.termination_reason !== undefined
      ? { terminationReason: node.command.termination_reason }
      : {}),
    ...(node.command?.exit_code !== undefined ? { exitCode: node.command.exit_code } : {}),
  }));
  const edges: RuntimeEdgeView[] = parsed.edges.map((edge) => ({
    from: edge.from_node_uuid,
    to: edge.to_node_uuid,
    kind: edge.kind,
  }));

  return {
    contractVersion: request.contractVersion,
    worktreeRoot: request.worktreeRoot,
    baselineRef: request.baselineRef,
    authorizationRef: request.authorizationRef,
    nodes,
    edges,
  };
}

function runCoreCli(
  executablePath: string,
  args: readonly string[],
  cwd: string | undefined,
  timeoutMs: number
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stdoutBytes = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const decoder = new StringDecoder('utf8');
    let child: ReturnType<typeof spawn>;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(ok ? stdout + decoder.end() : undefined);
    };
    try {
      child = spawn(executablePath, [...args], {
        ...(cwd !== undefined ? { cwd } : {}),
        shell: false,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve(undefined);
      return;
    }
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(false);
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > MAX_NODE_GRAPH_OUTPUT_BYTES) {
        child.kill('SIGKILL');
        finish(false);
        return;
      }
      stdout += decoder.write(chunk);
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => finish(code === 0));
  });
}

export async function loadCoreRuntimeNodeGraph(
  options: LoadCoreRuntimeNodeGraphOptions
): Promise<RuntimeNodeGraphProjection | undefined> {
  if (!isRequestValid(options)) return undefined;
  const args = ['get', ...(options.nodeId !== undefined ? [options.nodeId] : []), '--graph'];
  const stdout = await runCoreCli(
    options.executablePath ?? 'torcho',
    args,
    options.cwd,
    options.timeoutMs ?? DEFAULT_NODE_GRAPH_TIMEOUT_MS
  );
  if (stdout === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  return adaptCoreRuntimeNodeGraph(options, raw);
}
