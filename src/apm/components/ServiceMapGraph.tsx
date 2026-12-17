/**
 * The service map canvas (feature 10, DC-MAP-01/02): React Flow + dagre on the edges of the service
 * graph (or raw spans when filters need it). `focus` narrows it to one service and its neighbours.
 * Nodes, edges and popovers are the components of serviceMap/flow; this file wires data, layout,
 * find, legend, popovers and keyboard.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Button, Icon, Tooltip, useStyles2, useTheme2 } from '@grafana/ui';
import {
  Background,
  ControlButton,
  Controls,
  MiniMap,
  NodeChange,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useNavigate } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { useFiringAlerts } from '../alerts/useFiringAlerts';
import { useBaseline } from '../baseline/useBaseline';
import {
  isProbeRange,
  messagingConsumersQuery,
  ProbeCoverage,
  RUM_LANGUAGE,
  serviceLanguagesQuery,
  serviceMapDependenciesQuery,
  serviceMapEdgesQuery,
  serviceMapNeighboursQuery,
  withoutRum,
} from '../contracts/serviceMap';
import { useContract } from '../contracts/useContract';
import { rangeSecondsOf } from '../sql/buckets';
import { buildFlow, findMatches, stepMatch } from '../serviceMap/flow/build';
import { FindBox } from '../serviceMap/flow/controls/FindBox';
import { FilterPanel } from '../serviceMap/flow/controls/FilterPanel';
import { DiagnosticPanel } from '../serviceMap/flow/controls/DiagnosticPanel';
import { HiddenNodes } from '../serviceMap/flow/controls/HiddenNodes';
import { Legend } from '../serviceMap/flow/controls/Legend';
import { MAX_DRAWN_NODES, SizeGate } from '../serviceMap/flow/controls/SizeGate';
import { DependencyNode } from '../serviceMap/flow/nodes/DependencyNode';
import { GroupNode } from '../serviceMap/flow/nodes/GroupNode';
import { ServiceNode } from '../serviceMap/flow/nodes/ServiceNode';
import { MapEdge } from '../serviceMap/flow/edges/MapEdge';
import { EdgePopover } from '../serviceMap/flow/popover/EdgePopover';
import { NodePopover } from '../serviceMap/flow/popover/NodePopover';
import { MAP_EDGE_TYPE, MAP_NODE_TYPE, MapDirection, MapFlowNode } from '../serviceMap/flow/model';
import { healthColor, healthOf } from '../serviceMap/flow/style';
import {
  applyMapFilters,
  filtersFromUrl,
  filtersKey,
  filtersToUrl,
  MapFilters,
  MORE_DEPENDENCIES_ID,
  nodeSetChangedALot,
  MAX_VISIBLE_ALL,
} from '../serviceMap/filters';
import { missingConnectionsHint } from '../serviceMap/diagnose';
import { buildServiceGraph, ServiceGraph } from '../serviceMap/graph';
import { dependencyIdsOf, hiddenFromUrl, hiddenLabel, hiddenToUrl, hideNodes } from '../serviceMap/hidden';
import { alertsUrl, edgeDiscoverUrl, nodeUrls, UrlContext } from '../serviceMap/urls';

export const DEFAULT_HOPS = 1;
const LOADING_KEY = 'service-map';
/** Fit never zooms out below this: labels stay readable (0.7 cut off tall maps, so a fit shows all). */
const FIT_MIN_ZOOM = 0.4;
/** The minimap sits in the lower-right corner: a fit leaves its size free there instead of drawing under it. */
const MINIMAP_WIDTH = 140;
const MINIMAP_HEIGHT = 90;
const MINIMAP_MARGIN = 20;
const FIT_PADDING = {
  top: '8%',
  left: '8%',
  right: `${MINIMAP_WIDTH + MINIMAP_MARGIN}px`,
  bottom: `${MINIMAP_HEIGHT + MINIMAP_MARGIN}px`,
} as const;
const MINIMAP_NODE_STROKE = 3;
/** Compact canvas (overview and transaction cards): a small fixed height, no find box, legend or minimap. */
export const COMPACT_HEIGHT = 300;
const COMPACT_FIT_PADDING = 0.15;
const FIT_MS = 200;
const FOCUS_ZOOM = 1.2;
const POPOVER_WIDTH = 340;
const POPOVER_OFFSET = 12;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 2.5;

const NODE_TYPES = {
  [MAP_NODE_TYPE.service]: ServiceNode,
  [MAP_NODE_TYPE.dependency]: DependencyNode,
  [MAP_NODE_TYPE.group]: GroupNode,
};
const EDGE_TYPES = { [MAP_EDGE_TYPE]: MapEdge };
const FIT_OPTIONS = { padding: FIT_PADDING, minZoom: FIT_MIN_ZOOM, duration: FIT_MS };
const COMPACT_FIT_OPTIONS = { padding: COMPACT_FIT_PADDING, minZoom: FIT_MIN_ZOOM, duration: FIT_MS };
type XY = { x: number; y: number };
type Size = { width: number; height: number };
const NO_POSITIONS: Record<string, XY> = {};

export interface ServiceMapGraphProps {
  focus?: string;
  hops?: number;
  direction?: MapDirection;
  /** Keep one trace in this many (1 = all); see contracts/serviceMap.ts. */
  sampleEvery?: number;
  /** Reports the whole graph (the page's focus select lists its services). */
  onGraph?: (graph: ServiceGraph) => void;
  /**
   * A small card canvas of `focus` and its neighbours (needs `focus`): data from the service-scoped query
   * (DC-MAP-06) instead of the whole map; no find box, legend, minimap or filters; nodes do not drag;
   * a click goes to that service or dependency.
   */
  compact?: boolean;
}

/** `layout` ties a popover to the drawing it was opened on: a new drawing closes it. */
type Popover = {
  kind: 'node' | 'edge';
  id: string;
  x: number;
  y: number;
  /** The drawing scope it was opened in: data arriving (the dependencies) keeps it open, a new scope closes it. */
  scope: string;
};

export function ServiceMapGraph({
  focus,
  hops = DEFAULT_HOPS,
  direction = 'LR',
  sampleEvery = 1,
  onGraph,
  compact = false,
}: ServiceMapGraphProps) {
  const styles = useStyles2(getStyles);
  const { config, database, conditions, search, view, refreshNonce, setLoading } = useApm();
  const { timeRange } = search;
  const rangeSeconds = rangeSecondsOf(timeRange);
  // Long ranges: destinations are probed on short windows (approximate).
  const probe = isProbeRange(rangeSeconds);
  const mapInput = { database, tracesTable: config.logsTable, conditions, sampleEvery, rangeSeconds };
  // Two requests in parallel: services, edges and node stats draw first; dependencies join when they arrive.
  const scopedQuery = compact && focus !== undefined;
  const edges = useContract(
    scopedQuery ? serviceMapNeighboursQuery({ ...mapInput, service: focus }) : serviceMapEdgesQuery(mapInput),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const dependencies = useContract(
    scopedQuery ? null : serviceMapDependenciesQuery(mapInput),
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  // Language icons (and the browser services to leave out) and topic -> consumer edges: small side
  // queries that start once the edges are in, so they never compete with them.
  const tables = { database, tracesTable: config.logsTable };
  const sideReady = edges.data !== undefined && !edges.loading;
  const languages = useContract(
    sideReady ? serviceLanguagesQuery(tables) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const consumers = useContract(
    sideReady ? messagingConsumersQuery({ ...tables, conditions, sampleEvery }) : null,
    config.datasourceUid,
    timeRange,
    refreshNonce
  );
  const allEdges = useMemo(
    () => withoutRum([...(edges.data?.edges ?? []), ...(dependencies.data ?? [])], languages.data),
    [edges.data, dependencies.data, languages.data]
  );
  const extras = useMemo(
    () => ({ languages: languages.data, consumers: consumers.data, nodes: edges.data?.nodes }),
    [languages.data, consumers.data, edges.data]
  );
  const full = useMemo(() => buildServiceGraph(allEdges, extras), [allEdges, extras]);
  const alertCounts = useFiringAlerts(refreshNonce, search.environment);
  const scoped = useMemo(() => buildServiceGraph(allEdges, { ...extras, focus, hops }), [allEdges, extras, focus, hops]);
  const hiddenText = compact ? undefined : search.get(APM_URL.mapHidden);
  const hidden = useMemo(() => hiddenFromUrl(hiddenText), [hiddenText]);
  const visible = useMemo(() => hideNodes(scoped, hidden), [scoped, hidden]);
  const urlFilters = filtersFromUrl((key) => search.get(key));
  const filterText = filtersKey(urlFilters);
  const filters = useMemo(() => urlFilters, [filterText]); // eslint-disable-line react-hooks/exhaustive-deps -- keyed by its text
  const [revealedFor, setRevealedFor] = useState<string | undefined>();
  const revealKey = [focus ?? '', hops, filterText].join('|');
  const filtered = useMemo(
    () => applyMapFilters(visible, filters, { alertCounts, showHiddenDependencies: revealedFor === revealKey }),
    [visible, filters, alertCounts, revealedFor, revealKey]
  );
  const graph = filtered.graph;
  const serviceNames = useMemo(
    () => full.nodes.filter((n) => n.kind === 'service').map((n) => n.name).sort((a, b) => a.localeCompare(b)),
    [full]
  );
  const setFilters = (next: MapFilters) => search.setApm(filtersToUrl(next));
  const resetFilters = () => search.setApm(filtersToUrl({ kinds: [], health: [], alertsOnly: false, services: [], text: '', maxVisible: filters.maxVisible }));
  const panel = (
    <FilterPanel
      filters={filters}
      onChange={setFilters}
      onReset={resetFilters}
      serviceNames={serviceNames}
      shown={filtered.shown}
      total={filtered.total}
    />
  );
  const hideIds = (ids: string[]) => search.setApm({ [APM_URL.mapHidden]: hiddenToUrl([...new Set([...hidden, ...ids])]) });
  const restoreIds = (ids: string[]) =>
    search.setApm({ [APM_URL.mapHidden]: hiddenToUrl(hidden.filter((id) => !ids.includes(id))) });
  const hiddenPanel = (
    <HiddenNodes
      hidden={hidden.map((id) => ({ id, name: hiddenLabel(scoped, id) }))}
      onRestore={(id) => restoreIds([id])}
      onRestoreAll={() => restoreIds(hidden)}
    />
  );
  // Missing connections: findings come from the whole graph, the browser services the map leaves out and the hidden nodes.
  const rumNames = useMemo(
    () => Object.keys(languages.data ?? {}).filter((n) => languages.data?.[n] === RUM_LANGUAGE),
    [languages.data]
  );
  const diagnoseInput = useMemo(
    () => ({ graph: full, rum: new Set(rumNames), hidden }),
    [full, rumNames, hidden]
  );
  const [diagnosing, setDiagnosing] = useState<{ service: string } | undefined>();
  const diagnosticPanel = diagnosing && (
    <DiagnosticPanel
      input={diagnoseInput}
      serviceNames={[...new Set([...serviceNames, ...rumNames])].sort((a, b) => a.localeCompare(b))}
      initialSource={diagnosing.service}
      onClose={() => setDiagnosing(undefined)}
    />
  );
  const diagnoseButton = (
    <Button
      size="sm"
      variant="secondary"
      fill="text"
      icon="question-circle"
      tooltip="Open diagnostic tool"
      onClick={() => setDiagnosing({ service: focus ?? '' })}
      data-testid="apm-map-diagnose"
    >
      Missing connections?
    </Button>
  );
  const [linkCopied, setLinkCopied] = useState(false);
  const copyLink = () => {
    void navigator.clipboard?.writeText(window.location.href).then(() => setLinkCopied(true));
  };
  const copyButton = (
    <Button
      size="sm"
      variant="secondary"
      fill="text"
      icon="link"
      tooltip="Copy a link to this map: range, filters, focus and hidden nodes"
      onClick={copyLink}
      data-testid="apm-map-copy-link"
    >
      {linkCopied ? 'Link copied' : 'Copy link'}
    </Button>
  );
  const [forcedFor, setForcedFor] = useState<string | undefined>();
  const forced = forcedFor === (focus ?? '');

  useEffect(() => setLoading(LOADING_KEY, edges.loading), [edges.loading, setLoading]);
  useEffect(() => () => setLoading(LOADING_KEY, false), [setLoading]);
  useEffect(() => onGraph?.(full), [full, onGraph]);

  const urlContext: UrlContext = useMemo(
    () => ({ search: search.params.toString(), view, query: search.search, filters: search.filters, timeRange }),
    [search.params, search.search, search.filters, view, timeRange]
  );

  if (edges.error) {
    return (
      <Alert severity="error" title="Unable to load the service map">
        {edges.error}
      </Alert>
    );
  }
  if (edges.data && graph.nodes.length === 0) {
    if (compact) {
      return (
        <div className={styles.empty} data-testid="apm-map-empty">
          No connections found
        </div>
      );
    }
    const filteredOut = scoped.nodes.length > 0;
    return (
      <div data-testid="apm-map">
        {filteredOut && panel}
        {hiddenPanel}
        <div className={styles.caption}>{diagnoseButton}</div>
        {diagnosticPanel}
        <div className={styles.empty} data-testid="apm-map-empty">
          {hidden.length > 0 && visible.nodes.length === 0 && scoped.nodes.length > 0
            ? 'All nodes are hidden. Restore them from the list above.'
            : filters.alertsOnly && filteredOut
            ? 'No services with active alerts in this map.'
            : filteredOut
            ? 'No nodes match the filters.'
            : focus && full.nodes.length > 0
            ? `No service named "${focus}" in this map.`
            : 'No services available. We can’t find any services to map within the selected time range, search and environment.'}
        </div>
      </div>
    );
  }
  return (
    <div className={edges.loading ? styles.stale : styles.root} data-testid="apm-map">
      {edges.data && !compact && panel}
      {!compact && hiddenPanel}
      {!compact && diagnosticPanel}
      {!compact && (
      <div className={styles.caption}>
        {graph.nodes.length} services and dependencies, {graph.edges.length} connections
        <Tooltip content={sourceNote(sampleEvery, probe, edges.data?.probe)}>
          <Icon name="info-circle" size="sm" aria-label={sourceNote(sampleEvery, probe, edges.data?.probe)} />
        </Tooltip>
        {dependencies.loading && <span data-testid="apm-map-deps-loading">Loading dependencies...</span>}
        {dependencies.error && <span title={dependencies.error}>Dependencies unavailable</span>}
        {diagnoseButton}
        {copyButton}
      </div>
      )}
      {!compact && filtered.cut > 0 && filters.maxVisible !== null && (
        <div className={styles.caption} data-testid="apm-map-cap-note">
          Showing the {filters.maxVisible} most-called nodes; {filtered.cut} more {filtered.cut === 1 ? 'is' : 'are'}{' '}
          hidden.
          <Button
            size="sm"
            variant="secondary"
            fill="text"
            onClick={() => search.setApm({ [APM_URL.mapMaxVisible]: MAX_VISIBLE_ALL })}
          >
            Show all
          </Button>
        </div>
      )}
      {graph.nodes.length > MAX_DRAWN_NODES && !forced && !compact ? (
        <SizeGate count={graph.nodes.length} onShow={() => setForcedFor(focus ?? '')} />
      ) : (
        graph.nodes.length > 0 && (
          <ReactFlowProvider>
            <Canvas
              graph={graph}
              focus={focus}
              direction={direction}
              scope={[focus ?? '', hops, direction].join('|')}
              filterKey={filterText}
              onExpandHidden={() => setRevealedFor(revealKey)}
              sampleEvery={sampleEvery}
              approximate={probe}
              rangeSeconds={rangeSeconds}
              urlContext={urlContext}
              alertCounts={alertCounts}
              compact={compact}
              onHide={compact ? undefined : hideIds}
              hintFor={(name) => missingConnectionsHint(name, diagnoseInput)}
              onDiagnose={(service) => setDiagnosing({ service })}
            />
          </ReactFlowProvider>
        )
      )}
    </div>
  );
}

interface CanvasProps {
  graph: ServiceGraph;
  focus?: string;
  direction: MapDirection;
  /** What the user chose to look at (focus, hops, direction): a change refits and drops dragged positions. */
  scope: string;
  /** The filters in force: a change re-lays-out but keeps dragged positions, and refits only on a big change. */
  filterKey: string;
  /** The "N more dependencies" group was clicked. */
  onExpandHidden: () => void;
  sampleEvery: number;
  approximate: boolean;
  rangeSeconds: number;
  urlContext: UrlContext;
  alertCounts: ReadonlyMap<string, number>;
  compact: boolean;
  /** Hide nodes by id (absent = no Hide buttons). */
  onHide?: (ids: string[]) => void;
  /** Why a service shows no connections; undefined when it has some. */
  hintFor: (service: string) => string | undefined;
  onDiagnose: (service: string) => void;
}

function Canvas({
  graph,
  focus,
  direction,
  scope,
  filterKey,
  onExpandHidden,
  sampleEvery,
  approximate,
  rangeSeconds,
  urlContext,
  alertCounts,
  compact,
  onHide,
  hintFor,
  onDiagnose,
}: CanvasProps) {
  const fitOptions = compact ? COMPACT_FIT_OPTIONS : FIT_OPTIONS;
  const navigate = useNavigate();
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const flow = useReactFlow();
  const wrapper = useRef<HTMLDivElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const popoverBox = useRef<HTMLDivElement>(null);
  const [openPopover, setPopover] = useState<Popover | undefined>();
  const [findText, setFindText] = useState('');
  const [step, setStep] = useState(0);
  const baseline = useBaseline(!compact);
  const [legendOpen, setLegendOpen] = useState(false);
  const [showLabels, setShowLabels] = useState(false);
  const fullscreen = useFullscreen(wrapper);

  const base = useMemo(
    () => buildFlow(graph, { rangeSeconds, direction, focus, sampleEvery, approximate }),
    [graph, rangeSeconds, direction, focus, sampleEvery, approximate]
  );
  // Dragged positions hold (by node id) when data arrives, e.g. the dependencies, until the scope changes or the user resets them.
  const [moved, setMoved] = useState<{ scope: string; pos: Record<string, XY> }>({ scope, pos: {} });
  const positions = moved.scope === scope ? moved.pos : NO_POSITIONS;
  // Measured node sizes: controlled nodes must carry them back, or React Flow forgets them on the next
  // render (a drag rebuilds every node) and stops drawing edges, whose handles it can no longer place.
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const matches = useMemo(() => findMatches(graph.nodes, findText), [graph.nodes, findText]);
  const active = matches.length === 0 ? -1 : Math.min(step, matches.length - 1);
  const popover = openPopover?.scope === scope ? openPopover : undefined;
  const matchedIds = useMemo(() => new Set(matches.map((m) => m.id)), [matches]);
  const nodes = useMemo(
    () =>
      base.nodes.map((n) => ({
        ...n,
        position: positions[n.id] ?? n.position,
        measured: sizes[n.id],
        selected: popover?.kind === 'node' && popover.id === n.id,
        data: { ...n.data, matched: matchedIds.has(n.id), alerts: alertCounts.get(n.data.node.name) ?? 0, baseline: baseline.get(n.data.node.name) },
      })),
    [base.nodes, positions, sizes, matchedIds, popover, alertCounts, baseline]
  );
  const edges = useMemo(
    () =>
      base.edges.map((e) => ({
        ...e,
        data: { ...e.data!, showLabel: showLabels },
        selected: popover?.kind === 'edge' && popover.id === e.id,
      })),
    [base.edges, showLabels, popover]
  );
  const onNodesChange = useCallback(
    (changes: Array<NodeChange<MapFlowNode>>) => {
      const measured = changes.flatMap((c) =>
        c.type === 'dimensions' && c.dimensions ? [{ id: c.id, size: c.dimensions }] : []
      );
      if (measured.length > 0) {
        setSizes((s) => {
          const next = { ...s };
          measured.forEach((m) => (next[m.id] = m.size));
          return next;
        });
      }
      const drags = changes.flatMap((c) => (c.type === 'position' && c.position ? [{ id: c.id, to: c.position }] : []));
      if (drags.length > 0) {
        setMoved((m) => {
          const pos = m.scope === scope ? { ...m.pos } : {};
          drags.forEach((d) => (pos[d.id] = d.to));
          return { scope, pos };
        });
      }
    },
    [scope]
  );
  // True once the user has panned or zoomed the view: new data (the dependencies, a refresh) then keeps it.
  const userMovedView = useRef(false);
  const fittedScope = useRef<string | undefined>();
  const fittedFilter = useRef<string | undefined>();
  const drawnIds = useRef<ReadonlySet<string> | undefined>();
  const resetLayout = () => {
    setMoved({ scope, pos: {} });
    userMovedView.current = false;
    setTimeout(() => flow.fitView(fitOptions), 0);
  };

  // Fit the whole map when the drawing changes, unless only its data changed and the user has moved the view.
  // A filter change re-lays-out the nodes that stay (dragged ones keep their position: `moved` is keyed by
  // the scope, which filters are not part of) but refits only when the node set changed a lot, i.e. more
  // than half of the larger set is new or gone: small filter steps must not make the map jump under the cursor.
  useEffect(() => {
    const sameScope = fittedScope.current === scope;
    fittedScope.current = scope;
    const filtersChanged = fittedFilter.current !== filterKey;
    fittedFilter.current = filterKey;
    const previousIds = drawnIds.current;
    const ids = new Set(base.nodes.map((n) => n.id));
    drawnIds.current = ids;
    if (sameScope && filtersChanged && previousIds && !nodeSetChangedALot(previousIds, ids)) {
      return undefined;
    }
    if (sameScope && userMovedView.current) {
      return undefined;
    }
    userMovedView.current = false;
    const t = setTimeout(() => flow.fitView(fitOptions), 0);
    return () => clearTimeout(t);
  }, [base.nodes, flow, scope, filterKey, fitOptions]);

  useFindShortcut(findInput, !compact);

  const goToMatch = useCallback(
    (index: number) => {
      const node = base.nodes.find((n) => n.id === matches[index]?.id);
      if (node) {
        const c = flow.getInternalNode(node.id);
        const w = c?.measured.width ?? 0;
        const h = c?.measured.height ?? 0;
        flow.setCenter(node.position.x + w / 2, node.position.y + h / 2, {
          zoom: Math.max(flow.getZoom(), FOCUS_ZOOM),
          duration: FIT_MS,
        });
      }
    },
    [base.nodes, matches, flow]
  );
  // Typing or stepping centres the active match.
  const activeId = matches[active]?.id;
  useEffect(() => {
    if (activeId) {
      goToMatch(active);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new active match recentres, not every relayout
  }, [activeId]);
  const onStep = (dir: 1 | -1) => {
    const next = stepMatch(active, dir, matches.length);
    setStep(next);
  };

  const openAt = (kind: Popover['kind'], id: string, clientX: number, clientY: number) => {
    const box = wrapper.current?.getBoundingClientRect();
    if (!box) {
      return;
    }
    const x = Math.min(Math.max(clientX - box.left + POPOVER_OFFSET, 0), Math.max(box.width - POPOVER_WIDTH, 0));
    const y = Math.max(clientY - box.top + POPOVER_OFFSET, 0);
    setPopover({ kind, id, x, y, scope });
  };
  // The popover's height is only known once drawn: pull it up so its bottom stays inside the canvas.
  useLayoutEffect(() => {
    const height = popoverBox.current?.offsetHeight;
    const canvas = wrapper.current?.getBoundingClientRect().height;
    if (!openPopover || !height || !canvas) {
      return;
    }
    const y = Math.max(Math.min(openPopover.y, canvas - height), 0);
    if (y !== openPopover.y) {
      setPopover({ ...openPopover, y });
    }
  }, [openPopover]);
  // Compact: a click goes to the service or dependency (the focused service is the page it is on).
  const openNode = (id: string) => {
    const node = graph.nodes.find((n) => n.id === id);
    if (node && node.kind !== 'group' && node.name !== focus) {
      navigate(nodeUrls(graph, urlContext)(node).details);
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setPopover(undefined);
      return;
    }
    const el = e.target as HTMLElement;
    if (e.key === 'Enter' && el.classList?.contains('react-flow__node') && el.dataset.id) {
      if (compact) {
        openNode(el.dataset.id);
        return;
      }
      const r = el.getBoundingClientRect();
      openAt('node', el.dataset.id, r.right, r.top);
    }
  };

  const shown = popover ? resolve(popover, graph) : undefined;
  return (
    <div
      ref={wrapper}
      className={fullscreen.active ? styles.canvasFull : compact ? styles.canvasCompact : styles.canvas}
      role="region"
      aria-label={`Service map with ${graph.nodes.length} services and dependencies.`}
      onKeyDown={onKeyDown}
      data-testid="apm-map-canvas"
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        colorMode={theme.isDark ? 'dark' : 'light'}
        nodesDraggable={!compact}
        zoomOnScroll={!compact}
        preventScrolling={!compact}
        onNodesChange={onNodesChange}
        onNodeDragStart={() => setPopover(undefined)}
        onMoveStart={(event) => {
          // A null event is a programmatic move (fitView), not the user.
          userMovedView.current = userMovedView.current || event !== null;
        }}
        nodesConnectable={false}
        minZoom={MIN_ZOOM}
        maxZoom={MAX_ZOOM}
        fitView
        fitViewOptions={fitOptions}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(ev, n) => {
          if (compact) {
            openNode(n.id);
          } else if (n.id === MORE_DEPENDENCIES_ID) {
            onExpandHidden();
          } else {
            openAt('node', n.id, ev.clientX, ev.clientY);
          }
        }}
        onEdgeClick={(ev, e) => !compact && openAt('edge', e.id, ev.clientX, ev.clientY)}
        onPaneClick={() => setPopover(undefined)}
      >
        <Background />
        <Controls showInteractive={false} fitViewOptions={fitOptions}>
          {!compact && (<>
          <ControlButton
            onClick={resetLayout}
            title="Reset layout"
            aria-label="Reset layout"
            data-testid="apm-map-reset-layout"
          >
            <Icon name="sync" />
          </ControlButton>
          <ControlButton
            onClick={fullscreen.toggle}
            title={fullscreen.active ? 'Exit fullscreen (esc)' : 'Enter fullscreen'}
            aria-label={fullscreen.active ? 'Exit fullscreen (esc)' : 'Enter fullscreen'}
          >
            <Icon name={fullscreen.active ? 'compress-arrows' : 'expand-arrows-alt'} />
          </ControlButton>
          </>)}
        </Controls>
        {!compact && (
        <MiniMap
          pannable
          zoomable
          nodeColor={(n) => minimapColor(theme, n as MapFlowNode)}
          nodeStrokeWidth={MINIMAP_NODE_STROKE}
          maskColor={theme.isDark ? 'rgba(0, 0, 0, 0.5)' : 'rgba(240, 240, 240, 0.6)'}
          style={{ background: theme.colors.background.primary, width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT }}
          ariaLabel="Service map minimap. Use to navigate and zoom the map."
        />
        )}
      </ReactFlow>
      {!compact && (<>
      <div className={styles.topLeft}>
        <FindBox
          ref={findInput}
          text={findText}
          onText={(t) => {
            setFindText(t);
            setStep(0);
          }}
          count={matches.length}
          active={matches[active]?.name}
          onStep={onStep}
        />
      </div>
      <div className={styles.topRight}>
        <Legend
          open={legendOpen}
          onToggle={() => setLegendOpen((o) => !o)}
          showLabels={showLabels}
          onShowLabels={setShowLabels}
        />
      </div>
      </>)}
      {!compact && shown && popover && (
        <div
          ref={popoverBox}
          className={styles.popover}
          style={{ left: popover.x, top: popover.y, width: POPOVER_WIDTH }}
        >
          {shown.node ? (
            <NodePopover
              node={shown.node}
              graph={graph}
              scale={base.scale}
              links={nodeUrls(graph, urlContext)(shown.node)}
              onHide={
                onHide &&
                ((ids) => {
                  onHide(ids);
                  setPopover(undefined);
                })
              }
              dependencyIds={dependencyIdsOf(graph, shown.node.id)}
              connectionsHint={shown.node.kind === 'service' ? hintFor(shown.node.name) : undefined}
              onDiagnose={() => onDiagnose(shown.node!.name)}
              alerts={
                shown.node.kind === 'service'
                  ? { count: alertCounts.get(shown.node.name) ?? 0, href: alertsUrl(shown.node.name, urlContext.search) }
                  : undefined
              }
              onClose={() => setPopover(undefined)}
            />
          ) : (
            <EdgePopover
              edge={shown.edge!}
              source={shown.source!}
              target={shown.target!}
              scale={base.scale}
              discover={edgeDiscoverUrl(shown.edge!, graph, urlContext)}
              onClose={() => setPopover(undefined)}
            />
          )}
        </div>
      )}
    </div>
  );
}

function resolve(p: Popover, graph: ServiceGraph) {
  if (p.kind === 'node') {
    const node = graph.nodes.find((n) => n.id === p.id);
    return node && { label: node.name, node };
  }
  const edge = graph.edges.find((e) => e.id === p.id);
  const source = graph.nodes.find((n) => n.id === edge?.source);
  const target = graph.nodes.find((n) => n.id === edge?.target);
  return (
    edge &&
    source &&
    target && { label: `connection from ${source.name} to ${target.name}`, edge, source, target, node: undefined }
  );
}

function sourceNote(sampleEvery: number, probe: boolean, coverage?: ProbeCoverage): string {
  const sample =
    sampleEvery > 1
      ? ` Counts are scaled up from one trace in ${sampleEvery} (about ${Math.round(100 / sampleEvery)}%): values are approximate (~).`
      : ' All traces are counted.';
  if (probe) {
    return probeNote(sample, coverage);
  }
  return `From raw spans: server spans joined to their parent client spans, and client spans no instrumented service answered (dependencies). Browser spans are excluded.${sample}`;
}

function probeNote(sample: string, coverage?: ProbeCoverage): string {
  const unseen =
    coverage && coverage.total > 0 && coverage.unseen > 0
      ? ` ${Math.round((100 * coverage.unseen) / coverage.total)}% of the calls have a span name the probe did not see and are left out of the connections.`
      : '';
  return `Approximate (long range): where the calls go was learned from a few short windows of the range, and a connection's latency is the caller's own span.${unseen}${sample}`;
}

/** Minimap node fill: the health colour of the node. */
function minimapColor(theme: GrafanaTheme2, n: MapFlowNode): string {
  return healthColor(theme, healthOf(n.data.node.calls, n.data.node.failed));
}

/** Ctrl/Cmd+K focuses the find box instead of the browser's or Grafana's own handler. */
function useFindShortcut(input: React.RefObject<HTMLInputElement>, enabled: boolean) {
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [input, enabled]);
}

function useFullscreen(el: React.RefObject<HTMLElement>): { active: boolean; toggle: () => void } {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const onChange = () => setActive(document.fullscreenElement === el.current && el.current !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [el]);
  const toggle = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.current?.requestFullscreen?.();
    }
  };
  return { active, toggle };
}

const getStyles = (theme: GrafanaTheme2) => {
  const canvas = css`
    position: relative;
    width: 100%;
    height: max(520px, calc(100vh - 230px));
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    background: ${theme.colors.background.canvas};
    .react-flow__node:focus-visible {
      outline: 2px solid ${theme.colors.primary.border};
    }
  `;
  const float = css`
    position: absolute;
    z-index: 5;
    top: ${theme.spacing(1)};
  `;
  return {
    root: css``,
    caption: css`
      display: flex;
      align-items: center;
      gap: ${theme.spacing(0.5)};
      color: ${theme.colors.text.secondary};
      font-size: ${theme.typography.bodySmall.fontSize};
      margin-bottom: ${theme.spacing(1)};
    `,
    stale: css`
      opacity: 0.6;
      transition: opacity 0.2s;
    `,
    empty: css`
      padding: ${theme.spacing(4)};
      text-align: center;
      color: ${theme.colors.text.secondary};
    `,
    canvas,
    canvasCompact: css`
      ${canvas};
      height: ${COMPACT_HEIGHT}px;
    `,
    canvasFull: css`
      ${canvas};
      height: 100vh;
      border: 0;
    `,
    topLeft: css`
      ${float};
      left: ${theme.spacing(1)};
    `,
    topRight: css`
      ${float};
      right: ${theme.spacing(1)};
    `,
    popover: css`
      position: absolute;
      z-index: 10;
      background: ${theme.colors.background.primary};
      border: 1px solid ${theme.colors.border.medium};
      border-radius: ${theme.shape.radius.default};
      box-shadow: ${theme.shadows.z3};
    `,
  };
};
