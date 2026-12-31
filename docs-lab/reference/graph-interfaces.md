# Graph Interface Contracts

`tspec` and `torcho` separate four graph-related interfaces so human page hosting, offline task dependency graphs, and runtime execution trees never share unqualified names or snapshot shapes.

## 1. Local Page Host: `tspec graph`

- **Audience**: Humans and the desktop App (not agent queries or next-step hints).
- **Command**: `tspec graph [change] --no-open --port <port> --cwd <dir> [--change <id>] [--depth <n>] [--max-nodes <n>] [--store <id>] [--torcho-core <path>]`
- **Readiness protocol**: Writes a single readiness line starting with `serving http://127.0.0.1:<port>/` to `stderr` (and a summary line with `mode:`, `leaves:`, `waves:`, `nodes:`), leaving `stdout` empty.
- **Shutdown**: Handles `SIGINT` and `SIGTERM` and closes the HTTP listener cleanly.
- **HTTP endpoints**: `/` (HTML page), `/api/graph?change=<id>` (projected Org task graph JSON), identity protocol version `1` (`{ product: 'torcho-spec', service: 'task-graph', protocol: 1 }`).

## 2. tspec Internal Read-Only Task Graph (`loadProjectedOrgTaskGraph`)

- **Module export**: `torcho-spec/org-task-graph` (`src/core/org-task-graph.ts`).
- **Schema version**: `ORG_TASK_GRAPH_FORMAT_VERSION` = `3`.
- **Key fields**: `taskModel`, `sourcePath`, `sourceSha256`, `nodes` (`id`, `handle`, `position`, `title`, `level`, `depth`, `line`, `state`, `materializedState`, `role`, `parentId`, `childIds`, `dependencies`, `entry`, `delivery`, `summary`, `kind`, `decisionContext`), `rootIds`, `parentIds`, `leafIds`, `ownership`, `edges` (`fromTaskId`, `toTaskId`, `kind`), `dependencyDeclarations`, `summary`, `cycleEdges`, `diagnostics`.

## 3. Core `graph.list` RPC (Task Dependency Projection)

- **Owner**: `torcho-core`.
- **Purpose**: Exposes projected `tspec` Org task dependency graphs to remote or App clients without conflating them with runtime execution trees.
- **Schema version**: Versioned by the Core RPC contract (separate from `ORG_TASK_GRAPH_FORMAT_VERSION`).
- **Key fields**: Task identifiers/handles, task states (`TODO`, `DOING`, `VERIFY`, `WAITING`, `DONE`, `CANCELLED`, `ABORTED`), dependency edges, and readiness/blocker projection.

## 4. Core `node.graph` RPC (`RuntimeNodeGraphProjection`)

- **Owner**: `torcho-core` (projected read-only in `src/core/research/research-graph-projection.ts` as `RuntimeNodeGraphProjection`).
- **Purpose**: Exposes the live runtime execution tree of managed agents and command nodes.
- **Schema version**: `contractVersion` (independent of both `ORG_TASK_GRAPH_FORMAT_VERSION` and HTTP protocol version `1`).
- **Key fields**: `contractVersion`, `worktreeRoot`, `baselineRef`, `authorizationRef`, `nodes` (`RuntimeNodeView[]`), `edges` (`RuntimeEdgeView[]` with `from`, `to`, `kind`).
