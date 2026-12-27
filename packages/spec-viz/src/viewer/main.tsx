import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type {
  GraphDataSource,
  GraphOverlay,
  GraphSnapshot,
  ModelGraph,
  OverlayConnectionState,
  ResearchGraphKind,
  ResearchGraphViewState,
  ResearchGraphsPayload,
} from '../index.js';
import { createFetchDataSource } from '../host/index.js';
import {
  RESEARCH_GRAPH_KINDS,
  createDefaultResearchViewState,
  mergeOverlay,
  resolveViewerTabs,
  validateResearchGraphsPayload,
  type ViewerTabId,
} from '../contract/index.js';
import { mountStaticHost } from '../static-host/index.js';
import { FsmView, LanesView, ResearchGraphsView, TasksView, WavesView } from '../views/index.js';

export async function fetchGlobalFsms(fetchImpl: typeof fetch = globalThis.fetch): Promise<readonly ModelGraph[]> {
  const response = await fetchImpl('/api/fsms');
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`FSM request returned HTTP ${response.status}`);
  const body = (await response.json()) as { fsms?: unknown };
  if (!Array.isArray(body.fsms)) return [];
  return body.fsms.filter((entry): entry is ModelGraph => {
    if (typeof entry !== 'object' || entry === null) return false;
    const record = entry as Record<string, unknown>;
    return (
      typeof record.id === 'string' &&
      typeof record.kind === 'string' &&
      Array.isArray(record.nodes) &&
      Array.isArray(record.edges)
    );
  });
}

export async function fetchResearchGraphs(
  openGraphs: Readonly<Record<ResearchGraphKind, boolean>>,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<ResearchGraphsPayload | undefined> {
  const openKinds = RESEARCH_GRAPH_KINDS.filter((kind) => openGraphs[kind]);
  const url = openKinds.length > 0 ? `/api/research?open=${openKinds.join(',')}` : '/api/research';
  const response = await fetchImpl(url);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Research request returned HTTP ${response.status}`);
  const body = (await response.json()) as { research?: unknown };
  if (body.research === undefined) return undefined;
  const validated = validateResearchGraphsPayload(body.research, '$.research');
  if (!validated.ok) throw new Error(`Invalid research payload: ${validated.error.message}`);
  return validated.value;
}

async function resolveChangeId(): Promise<string | undefined> {
  const requested = new URLSearchParams(window.location.search).get('change');
  if (requested) return requested;
  const response = await fetch('/api/graph/v1/changes');
  if (!response.ok) throw new Error(`Changes request returned HTTP ${response.status}`);
  const body = (await response.json()) as { changes?: unknown };
  if (!Array.isArray(body.changes)) return undefined;
  return body.changes.find((value): value is string => typeof value === 'string');
}

export function ViewerApp({
  initialSnapshot,
  dataSource,
  fetchImpl = globalThis.fetch,
}: {
  initialSnapshot: GraphSnapshot;
  dataSource: GraphDataSource;
  fetchImpl?: typeof fetch;
}) {
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [overlay, setOverlay] = useState<GraphOverlay | undefined>(undefined);
  const [connection, setConnection] = useState<OverlayConnectionState>('idle');
  const [view, setView] = useState<ViewerTabId>('tasks');
  const [fetchedFsms, setFetchedFsms] = useState<readonly ModelGraph[] | undefined>(undefined);
  const [fetchedResearch, setFetchedResearch] = useState<ResearchGraphsPayload | undefined>(undefined);
  const [researchViewState, setResearchViewState] = useState<ResearchGraphViewState>(() =>
    createDefaultResearchViewState()
  );

  useEffect(() => {
    const unsubscribe = dataSource.subscribeOverlay?.((event) => {
      if (event.type === 'connection') setConnection(event.state);
      else if (event.type === 'snapshot') setSnapshot(event.snapshot);
      else setOverlay(event.overlay);
    });
    return () => unsubscribe?.();
  }, [dataSource]);

  useEffect(() => {
    if (snapshot.graphs !== undefined && snapshot.graphs.length > 0) return;
    let active = true;
    void fetchGlobalFsms(fetchImpl)
      .then((fsms) => {
        if (active && fsms.length > 0) setFetchedFsms(fsms);
      })
      .catch(() => { /* Keep existing empty FSM state when /api/fsms is unreachable. */ });
    return () => {
      active = false;
    };
  }, [snapshot.graphs, fetchImpl]);

  useEffect(() => {
    if (snapshot.research !== undefined) return;
    let active = true;
    void fetchResearchGraphs(createDefaultResearchViewState().openGraphs, fetchImpl)
      .then((payload) => {
        if (active) setFetchedResearch(payload);
      })
      .catch(() => { /* Keep Research tab hidden when /api/research is disabled or unreachable. */ });
    return () => {
      active = false;
    };
  }, [snapshot.research, fetchImpl]);

  const requestResearchOpen = (graph: ResearchGraphKind) => {
    const nextOpen: Readonly<Record<ResearchGraphKind, boolean>> = {
      ...researchViewState.openGraphs,
      [graph]: true,
    };
    void fetchResearchGraphs(nextOpen, fetchImpl)
      .then((payload) => {
        if (payload !== undefined) setFetchedResearch(payload);
      })
      .catch(() => { /* Preserve previous research state if refresh fails. */ });
  };

  const effectiveSnapshot = useMemo<GraphSnapshot>(() => {
    const graphs =
      snapshot.graphs !== undefined && snapshot.graphs.length > 0 ? snapshot.graphs : fetchedFsms;
    const research = fetchedResearch ?? snapshot.research;
    return {
      ...snapshot,
      ...(graphs !== undefined ? { graphs } : {}),
      ...(research !== undefined ? { research } : {}),
    };
  }, [snapshot, fetchedFsms, fetchedResearch]);

  const merged = useMemo(() => {
    if (!overlay) return effectiveSnapshot;
    const result = mergeOverlay(effectiveSnapshot, overlay);
    return result.ok ? result.value : effectiveSnapshot;
  }, [effectiveSnapshot, overlay]);

  const views = useMemo(() => resolveViewerTabs(merged), [merged]);
  const activeView: ViewerTabId = view === 'research' && merged.research === undefined ? 'tasks' : view;

  return (
    <div className="ltg-root ltg-viewer" data-ltg-theme="system">
      <header className="ltg-viewer__header">
        <h1 className="ltg-viewer__title">{snapshot.change.title}</h1>
        <nav className="ltg-viewer__tabs" aria-label="Graph views">
          {views.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="ltg-viewer__tab"
              aria-pressed={activeView === entry.id}
              onClick={() => setView(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </nav>
        <span className="ltg-viewer__status" data-testid="viewer-status">
          {snapshot.revision} · {connection}
        </span>
      </header>
      <main className="ltg-viewer__body">
        {activeView === 'tasks' && <TasksView snapshot={merged} />}
        {activeView === 'fsm' && <FsmView snapshot={merged} />}
        {activeView === 'waves' && <WavesView snapshot={merged} />}
        {activeView === 'lanes' && <LanesView snapshot={merged} />}
        {activeView === 'research' && merged.research !== undefined && (
          <ResearchGraphsView
            research={merged.research}
            viewState={researchViewState}
            onViewStateChange={setResearchViewState}
            onRequestOpen={requestResearchOpen}
          />
        )}
      </main>
    </div>
  );
}

async function start(): Promise<void> {
  const container = document.getElementById('root');
  if (!container) throw new Error('Viewer root container is missing');
  let changeId: string | undefined;
  try {
    changeId = await resolveChangeId();
  } catch (error) {
    container.textContent = `Unable to resolve change: ${error instanceof Error ? error.message : String(error)}`;
    return;
  }
  if (!changeId) {
    container.textContent = 'No change is available';
    return;
  }
  const api = `/api/graph/v1/changes/${encodeURIComponent(changeId)}`;
  const dataSource = createFetchDataSource({
    snapshotUrl: `${api}/snapshot`,
    overlayUrl: `${api}/events`
  });
  mountStaticHost({
    container,
    source: dataSource,
    renderViewer: ({ snapshot, dataSource }) => {
      container.textContent = '';
      const root = createRoot(container);
      root.render(<ViewerApp initialSnapshot={snapshot} dataSource={dataSource} />);
      return () => root.unmount();
    }
  });
}

if (typeof document !== 'undefined' && document.getElementById('root')) {
  void start();
}
