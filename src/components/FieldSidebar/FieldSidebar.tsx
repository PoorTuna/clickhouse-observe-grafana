import { MAX_MAP_KEY_FIELDS } from '../../sql/keys';
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Icon, Input, useStyles2 } from '@grafana/ui';
import { useVirtualizer } from '@tanstack/react-virtual';
import { FieldModel, FieldType } from '../../sql/fieldModel';
import { SourceConfigContext } from '../App/App';
import { cleanPins, loadFieldPins, loadFieldUsage, mergePins, popularWithPins, recordFieldUse, toggleFieldPin } from '../../state/fieldUsage';
import { FieldTypeFilter } from './FieldTypeFilter';
import { useFields } from '../FieldsContext';
import { DocumentFieldItem, FieldItem } from './FieldItem';
import { FilterPill, LogsQueryState, SelectedColumn } from '../../types';

// Moved to src/data/columns.ts (shared with the Lens hand-off); re-exported for existing importers.
export { makeColumnKey, fieldToColumn } from '../../data/columns';
import { DOCUMENT_COLUMN, fieldToColumn, isDocumentColumn } from '../../data/columns';

interface FieldSidebarProps {
  queryState: LogsQueryState;
  timeRange: TimeRange;
  onToggleColumn: (col: SelectedColumn) => void;
  onAddFilter: (f: FilterPill) => void;
  onCollapse: () => void;
  /** Break the histogram down by a field (field stats popover action). */
  onSetBreakdown?: (field: FieldModel) => void;
  /** Open a field on the Visualize page (popover Visualize button). */
  onVisualize?: (field: FieldModel) => void;
}

type Group = 'selected' | 'popular' | 'available';

/**
 * The rows of the field list, in column order with each container's inner fields where the
 * container is (`LogAttributes.http.method` right at `LogAttributes`), sorted by name.
 *
 * JSON containers are never a row: every path is a real field (FieldsContext Phase C), and a row
 * would only offer top values over a whole JSON column. Map containers work the same way once their
 * keys are known (Phase D); one stays a row when no keys were found or the key list was capped, so
 * its keys can still be browsed (FieldKeysPopover), and so does one in `keep` (a column of the grid,
 * so it can be removed here). Containers stay in `fields` either way:
 * LogDetailDrawer derives its attribute sections from them.
 */
export function listableFields(fields: FieldModel[], keep: ReadonlySet<string> = new Set()): FieldModel[] {
  const parentOf = (f: FieldModel) =>
    f.source === 'map' ? f.mapColumn : f.source === 'json' ? f.jsonColumn : f.source === 'tuple' ? f.tupleColumn : undefined;
  const containers = new Set(fields.filter((f) => f.source === 'column').map((f) => f.name));
  const children = new Map<string, FieldModel[]>();
  for (const f of fields) {
    const p = parentOf(f);
    if (p && containers.has(p)) {
      const list = children.get(p);
      if (list) {
        list.push(f);
      } else {
        children.set(p, [f]);
      }
    }
  }
  const out: FieldModel[] = [];
  for (const f of fields) {
    const p = parentOf(f);
    if (p && containers.has(p)) {
      continue; // listed with its column
    }
    const kids = f.source === 'column' ? (children.get(f.name) ?? []) : [];
    const showContainer =
      !(f.source === 'column' && f.type === 'json') &&
      (keep.has(f.id) || !(f.source === 'column' && f.type === 'map' && kids.length > 0 && kids.length < MAX_MAP_KEY_FIELDS));
    if (showContainer) {
      out.push(f);
    }
    out.push(...[...kids].sort((a, b) => a.displayName.localeCompare(b.displayName)));
  }
  return out;
}

export function FieldSidebar({
  queryState,
  timeRange,
  onToggleColumn,
  onAddFilter,
  onCollapse,
  onSetBreakdown,
  onVisualize,
}: FieldSidebarProps) {
  const styles = useStyles2(getStyles);
  const { fields, loading, complete, sampled, scanAll, refresh } = useFields();
  const config = useContext(SourceConfigContext);
  const [nameFilter, setNameFilter] = useState('');
  // Type filter belongs to one table: switching data view to another table starts unfiltered.
  const usageTable = `${config.database}.${config.logsTable}`;
  const [typeFilterState, setTypeFilterState] = useState<{ table: string; types: Set<FieldType> }>(() => ({
    table: usageTable,
    types: new Set(),
  }));
  const typeFilter = useMemo(
    () => (typeFilterState.table === usageTable ? typeFilterState.types : new Set<FieldType>()),
    [typeFilterState, usageTable]
  );
  const setTypeFilter = useCallback((types: Set<FieldType>) => setTypeFilterState({ table: usageTable, types }), [usageTable]);
  const [collapsed, setCollapsed] = useState<Record<Group, boolean>>({ selected: false, popular: false, available: false });

  const selectedIds = useMemo(
    () => new Set(queryState.columns.map((c) => c.id)),
    [queryState.columns]
  );

  // Popular fields (DISC-SIDEBAR-01): fields used from this list before, per viewer and table.
  // In-memory counts per table are the source for this page view (storage only seeds them).
  const [usageByTable, setUsageByTable] = useState<Record<string, Record<string, number>>>({});
  const counts = useMemo(() => usageByTable[usageTable] ?? loadFieldUsage(usageTable), [usageByTable, usageTable]);
  // Hand-pinned Popular fields, same scope; in-memory per table like the counts.
  const [pinsByTable, setPinsByTable] = useState<Record<string, string[]>>({});
  const pins = useMemo(() => pinsByTable[usageTable] ?? loadFieldPins(usageTable), [pinsByTable, usageTable]);
  const adminPins = useMemo(() => cleanPins(config.popularFields), [config.popularFields]);
  const adminSet = useMemo(() => new Set(adminPins), [adminPins]);
  // A pin the user toggles with the mouse keeps its row where it is (the pin mark changes at once)
  // until the pointer leaves the row, so nothing moves out from under the cursor. `prevPins` is the
  // list the groups were built from before the click.
  const [hold, setHold] = useState<{ id: string; prevPins: string[] } | null>(null);
  // Fields the user explicitly unpinned this session: not auto-promoted back into Popular by usage.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [focusPinId, setFocusPinId] = useState<string | null>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const onTogglePin = useCallback(
    (field: FieldModel, viaKeyboard: boolean) => {
      if (adminSet.has(field.id)) {
        return;
      }
      setPinsByTable((p) => ({ ...p, [usageTable]: toggleFieldPin(usageTable, field.id, pins) }));
      setDismissed((d) => {
        const n = new Set(d);
        if (pins.includes(field.id)) {
          n.add(field.id);
        } else {
          n.delete(field.id);
        }
        return n;
      });
      if (viaKeyboard) {
        // Keyboard: the row moves at once and focus follows it to its pin button in the new group.
        setHold(null);
        setFocusPinId(field.id);
      } else {
        setHold((h) => (h && h.id === field.id ? h : { id: field.id, prevPins: pins }));
      }
    },
    [usageTable, pins, adminSet]
  );
  const onRowRelease = useCallback((id: string) => setHold((h) => (h && h.id === id ? null : h)), []);
  useEffect(() => {
    if (!focusPinId) {
      return;
    }
    const el = sidebarRef.current?.querySelector<HTMLElement>(`[data-pin-for="${CSS.escape(focusPinId)}"]`);
    el?.focus();
    setFocusPinId(null);
  }, [focusPinId, pins]);
  const groupPins = useMemo(() => mergePins(adminPins, hold ? hold.prevPins : pins), [adminPins, hold, pins]);
  const allPinSet = useMemo(() => new Set(mergePins(adminPins, pins)), [adminPins, pins]);
  const listable = useMemo(() => listableFields(fields, selectedIds), [fields, selectedIds]);
  const listableIds = useMemo(() => new Set(listable.map((f) => f.id)), [listable]);
  // Only fields that are rows of this list count (not drilled Map keys), so Popular never fills
  // with ids it can't show.
  const noteUse = useCallback(
    (fieldId: string) => {
      if (listableIds.has(fieldId)) {
        setUsageByTable((u) => ({ ...u, [usageTable]: recordFieldUse(usageTable, fieldId, counts) }));
      }
    },
    [listableIds, usageTable, counts]
  );
  const onToggleFromList = useCallback(
    (field: FieldModel) => {
      if (!selectedIds.has(field.id)) {
        noteUse(field.id);
      }
      onToggleColumn(fieldToColumn(field));
    },
    [selectedIds, noteUse, onToggleColumn]
  );
  const onFilterFromList = useCallback(
    (pill: FilterPill) => {
      const f = listable.find((x) => x.sqlExpr === pill.field);
      if (f) {
        noteUse(f.id);
      }
      onAddFilter(pill);
    },
    [listable, noteUse, onAddFilter]
  );

  // Single flat, filterable list split into Selected / Popular / Available, no Empty group (a
  // filter-aware presence check needs a dedicated sample query; removed in the perf plan — see
  // DECISIONS D13).
  //
  // Container columns and their inner fields: see listableFields.
  const nameMatched = useMemo(() => {
    const lc = nameFilter.toLowerCase();
    return nameFilter
      ? listable.filter((f) => f.displayName.toLowerCase().includes(lc) || f.name.toLowerCase().includes(lc))
      : listable;
  }, [listable, nameFilter]);
  // Type counts reflect the name search, so the filter popover shows what's actually listable.
  const typeCounts = useMemo(() => {
    const c: Partial<Record<FieldType, number>> = {};
    for (const f of nameMatched) {
      c[f.type] = (c[f.type] ?? 0) + 1;
    }
    return c;
  }, [nameMatched]);
  const { selected, popular, unselected } = useMemo(() => {
    const filtered = typeFilter.size > 0 ? nameMatched.filter((f) => typeFilter.has(f.type)) : nameMatched;
    const byId = new Map(filtered.map((f) => [f.id, f]));
    // Pinned ids that no longer exist (or are filtered out) are skipped by the eligibility check.
    const { ids: popularIds } = popularWithPins(counts, groupPins, 5, (id) => byId.has(id) && !selectedIds.has(id), dismissed);
    const popularSet = new Set(popularIds);
    return {
      selected: filtered.filter((f) => selectedIds.has(f.id)),
      popular: popularIds.map((id) => byId.get(id)!),
      unselected: filtered.filter((f) => !selectedIds.has(f.id) && !popularSet.has(f.id)),
    };
  }, [nameMatched, typeFilter, selectedIds, counts, groupPins, dismissed]);

  // The virtual Document entry: top of Selected while it is a column, else top of Available. It
  // follows the name search ("doc") and hides under a type filter (it has no type).
  const documentShown = queryState.columns.some(isDocumentColumn);
  const documentListed = typeFilter.size === 0 && 'document'.includes(nameFilter.trim().toLowerCase());
  const documentRow = (
    <DocumentFieldItem isSelected={documentShown} onToggle={() => onToggleColumn(DOCUMENT_COLUMN)} />
  );
  const groupHeader = (g: Group, label: string, n: number, info: string) => (
    <button
      type="button"
      className={styles.groupHeader}
      aria-expanded={!collapsed[g]}
      title={info}
      onClick={() => setCollapsed((c) => ({ ...c, [g]: !c[g] }))}
    >
      <Icon name={collapsed[g] ? 'angle-right' : 'angle-down'} size="sm" />
      <span className={styles.sectionLabel}>{label}</span>
      <span className={styles.countBadge} aria-label={`${n} fields`}>
        {n}
      </span>
    </button>
  );
  // A field a core column already shows (Body under "Message"): no second column for it.
  const coreShownAs = useMemo(
    () => new Map(queryState.columns.filter((c) => c.isCore && c.type !== 'time').map((c) => [c.sqlExpr, c.displayName] as const)),
    [queryState.columns]
  );
  const itemProps = {
    coreShownAs,
    queryState,
    timeRange,
    onToggleColumn: onToggleFromList,
    onAddFilter: onFilterFromList,
    onSetBreakdown,
    onVisualize,
    pinnedIds: allPinSet,
    adminPinnedIds: adminSet,
    onTogglePin,
    onRowRelease,
  };

  // The unselected list is the one that scales with schema width — a table with hundreds of
  // columns, or Map/JSON columns that explode into thousands of discovered keys/paths, used to
  // render every one of them as a real DOM row with no windowing. Virtualize just this list
  // (react-virtual is already a dependency) — "Selected" stays plain since it's bounded by
  // however many columns the user has actually added to the grid.
  const listScrollRef = useRef<HTMLDivElement>(null);
  const rowVirtualizer = useVirtualizer({
    count: unselected.length,
    getScrollElement: () => listScrollRef.current,
    estimateSize: () => 32,
    overscan: 12,
  });

  return (
    <div className={styles.sidebar} ref={sidebarRef} onMouseLeave={() => setHold(null)}>
      <div className={styles.header}>
        <span className={styles.title}>Fields</span>
        {(loading || complete === false) && <Icon name="sync" size="xs" className={styles.spinner} />}
        <button className={styles.refreshBtn} onClick={refresh} title="Refresh field list">
          <Icon name="sync" size="xs" />
        </button>
        <button className={styles.refreshBtn} onClick={onCollapse} title="Collapse sidebar">
          <Icon name="angle-double-left" size="xs" />
        </button>
      </div>

      <div className={styles.searchRow}>
        <Input
          prefix={<Icon name="search" />}
          placeholder="Search field names"
          aria-label="Search field names"
          value={nameFilter}
          onChange={(e) => setNameFilter(e.currentTarget.value)}
          className={styles.search}
        />
        <FieldTypeFilter counts={typeCounts} selected={typeFilter} onChange={setTypeFilter} />
      </div>

      {selected.length + (documentShown && documentListed ? 1 : 0) > 0 && (
        <section className={styles.section} aria-label="Selected fields">
          {groupHeader('selected', 'Selected fields', selected.length + (documentShown && documentListed ? 1 : 0), 'Fields shown as table columns')}
          {!collapsed.selected && documentShown && documentListed && documentRow}
          {!collapsed.selected && selected.map((f) => <FieldItem key={f.id} field={f} isSelected {...itemProps} />)}
        </section>
      )}

      {popular.length > 0 && (
        <section className={styles.section} aria-label="Popular fields">
          {groupHeader('popular', 'Popular fields', popular.length, 'Fields you pinned or use most often in this table')}
          {!collapsed.popular && popular.map((f) => <FieldItem key={f.id} field={f} isSelected={false} {...itemProps} />)}
        </section>
      )}

      <section className={styles.availableSection} aria-label="Available fields">
        {groupHeader('available', 'Available fields', unselected.length + (!documentShown && documentListed ? 1 : 0), 'All other fields in this table')}
        {!collapsed.available && !documentShown && documentListed && documentRow}
        {loading && fields.length === 0 && <div className={styles.empty}>Loading fields…</div>}
        {!loading && complete === false && (
          <div className={styles.empty} role="status" data-testid="fields-loading-more">
            Loading more fields…
          </div>
        )}
        {complete !== false && sampled && (
          <div className={styles.empty} data-testid="fields-sampled">
            Large table: JSON fields come from a sample and rare ones may be missing.{' '}
            {scanAll && (
              <button type="button" className={styles.refreshBtn} onClick={scanAll}>
                Scan all fields
              </button>
            )}
          </div>
        )}
        {!loading && fields.length === 0 && <div className={styles.empty}>No fields discovered yet</div>}
        {!loading && fields.length > 0 && selected.length + popular.length + unselected.length === 0 && !documentListed && (
          <div className={styles.empty}>No fields match</div>
        )}
        <div ref={listScrollRef} className={styles.availableScroll} hidden={collapsed.available}>
          <div style={{ height: rowVirtualizer.getTotalSize(), position: 'relative' }}>
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const f = unselected[vRow.index];
              return (
                <div
                  key={f.id}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  <FieldItem field={f} isSelected={false} {...itemProps} />
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  sidebar: css`
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1.25)};
    /* Was overflow-y: auto on the whole sidebar — the field list now scrolls itself (see
     * availableScroll) so the virtualizer's getScrollElement() has a bounded, measurable
     * viewport instead of an ever-growing one. */
    overflow: hidden;
    border-right: 1px solid ${theme.colors.border.weak};
    padding: ${theme.spacing(1)};
  `,
  header: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
  `,
  title: css`
    font-size: ${theme.typography.body.fontSize};
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.secondary};
    text-transform: uppercase;
    letter-spacing: 0.05em;
    flex: 1;
  `,
  spinner: css`
    color: ${theme.colors.text.secondary};
    animation: spin 1s linear infinite;
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
  refreshBtn: css`
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 2px;
    color: ${theme.colors.text.secondary};
    border-radius: ${theme.shape.radius.default};
    display: flex;
    align-items: center;
    &:hover { color: ${theme.colors.text.primary}; background: ${theme.colors.action.hover}; }
  `,
  searchRow: css`
    display: flex;
    gap: ${theme.spacing(0.5)};
    align-items: center;
  `,
  groupHeader: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    background: transparent;
    border: none;
    padding: 0;
    cursor: pointer;
    color: ${theme.colors.text.secondary};
    text-align: left;
    &:hover { color: ${theme.colors.text.primary}; }
  `,
  countBadge: css`
    margin-left: auto;
    font-size: ${theme.typography.bodySmall.fontSize};
    padding: 0 ${theme.spacing(0.75)};
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    color: ${theme.colors.text.secondary};
    font-variant-numeric: tabular-nums;
  `,
  search: css`
    flex: 1;
    font-size: ${theme.typography.body.fontSize};
    & input {
      padding-top: ${theme.spacing(1.25)};
      padding-bottom: ${theme.spacing(1.25)};
    }
  `,
  section: css`
    display: flex;
    flex-direction: column;
    gap: 1px;
  `,
  availableSection: css`
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    gap: 1px;
  `,
  availableScroll: css`
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  `,
  sectionLabel: css`
    font-size: 13px;
    font-weight: ${theme.typography.fontWeightMedium};
    color: ${theme.colors.text.secondary};
    padding: ${theme.spacing(0.5)} ${theme.spacing(0.5)} 2px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  `,
  empty: css`
    font-size: ${theme.typography.body.fontSize};
    color: ${theme.colors.text.disabled};
    padding: ${theme.spacing(1)} ${theme.spacing(0.5)};
  `,
});
