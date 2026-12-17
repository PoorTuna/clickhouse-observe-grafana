/**
 * One waterfall row (APM-WATERFALL-02/03/05): indent, fold toggle with the descendant count, name,
 * service dot, then the bar on the shared axis with its duration, the critical path segments and the
 * error marks. The row is a button (Enter opens the flyout) like Kibana's.
 */
import React from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Badge, Icon, useStyles2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { formatDuration } from '../../format';
import { viewErrorLink } from './links';
import { CRITICAL_PATH_COLOR, ERROR_MARK_COLOR } from './colors';
import { PathSegment } from './criticalPath';
import { ErrorMark, WaterfallRow } from './tree';

/** Indent per depth level (Kibana: 8 px), plus the toggle's own width. */
const INDENT_PX = 8;
const MIN_BAR_PX = 2;
const BAR_HEIGHT = 16;
const PATH_HEIGHT = 8;
const MARK_SIZE = 8;
/** The duration label goes right of a bar that ends before this share of the axis... */
const LABEL_RIGHT_LIMIT = 0.88;
/** ...else left of it when the bar starts after this share (room for "999 ms", about 50 px at 1280 px)... */
const LABEL_LEFT_ROOM = 0.12;
/** ...else inside the bar's right end. */
interface LabelPlacement {
  inside: boolean;
  style: React.CSSProperties;
}

interface Props {
  row: WaterfallRow;
  axisUs: number;
  color: string;
  collapsed: boolean;
  selected: boolean;
  focused: boolean;
  /** Critical path segments of this row; undefined when the switch is off or the row is not on the path. */
  segments: PathSegment[] | undefined;
  showPath: boolean;
  marks: ErrorMark[] | undefined;
  /** Logs of this span (the trace's log counts); the glyph shows when above 0. */
  logCount?: number;
  /** The span outlives its parent (async work): a marker beside the name. */
  isAsync?: boolean;
  traceId: string;
  onToggle: () => void;
  onSelect: () => void;
}

export function WaterfallRowView({
  row,
  axisUs,
  color,
  collapsed,
  selected,
  focused,
  segments,
  showPath,
  marks,
  logCount,
  isAsync,
  traceId,
  onToggle,
  onSelect,
}: Props) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const pct = (us: number) => (axisUs > 0 ? `${(us / axisUs) * 100}%` : '0%');
  const left = Math.max(0, row.offset + row.skew);
  const placement = labelPosition(left, row.durationUs, axisUs);
  const hasChildren = row.childIds.length > 0;
  const label = `View details for ${row.name}`;
  return (
    <div
      className={cx(styles.row, selected && styles.selected, focused && styles.focused)}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-selected={selected}
      aria-label={label}
      tabIndex={0}
      data-testid="apm-waterfall-row"
      data-span-id={row.id}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <div className={styles.nameCol} style={{ paddingLeft: row.depth * INDENT_PX + 4 }}>
        {hasChildren ? (
          <button
            type="button"
            className={styles.toggle}
            aria-label={collapsed ? `Expand ${row.name}` : `Collapse ${row.name}`}
            aria-expanded={!collapsed}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
          >
            <Icon name={collapsed ? 'angle-right' : 'angle-down'} />
            <span className={styles.count}>{row.descendants}</span>
          </button>
        ) : (
          <span className={styles.toggleSpacer} />
        )}
        <span className={styles.dot} style={{ background: color }} />
        {row.spanType === 'db' && (
          <Icon name="database" size="sm" className={styles.dbIcon} data-testid="apm-waterfall-db-icon" />
        )}
        <span className={styles.name} title={row.name}>
          {row.name}
        </span>
        {row.dbStatement && (
          <span className={styles.preview} title={row.dbStatement} data-testid="apm-waterfall-db-preview">
            {dbPreview(row.dbStatement)}
          </span>
        )}
        {isAsync && (
          <span className={styles.logs} title="Async: this span ends after its parent" data-testid="apm-waterfall-async-marker">
            <Icon name="clock-nine" size="sm" />
          </span>
        )}
        <span className={styles.service}>{row.service}</span>
        {logCount !== undefined && logCount > 0 && (
          <span
            className={styles.logs}
            title={`${logCount} log${logCount === 1 ? '' : 's'}`}
            data-testid="apm-waterfall-log-glyph"
          >
            <Icon name="file-alt" size="sm" />
          </span>
        )}
        {/* Failure and View error live in the name column (as in Kibana): on the timeline they clipped at the
            bar's edge; here the span name truncates to make room. */}
        {(row.outcome === 'failure' || row.errorCount > 0) && (
          <span className={styles.errorCell}>
            {row.outcome === 'failure' && <Badge color="red" text="failure" />}
            {row.errorCount > 0 && (
              <Link
                className={styles.viewError}
                to={viewErrorLink(row.service, traceId, row.id, location.search)}
                onClick={(e) => e.stopPropagation()}
              >
                View error
              </Link>
            )}
          </span>
        )}
      </div>
      <div className={styles.timeCol}>
        <div
          className={styles.bar}
          data-testid="apm-waterfall-bar"
          style={{
            left: pct(left),
            width: `max(${MIN_BAR_PX}px, ${pct(row.durationUs)})`,
            background: showPath ? withAlpha(color, 0.5) : color,
          }}
        />
        {showPath &&
          segments
            ?.filter((s) => s.self)
            .map((s, i) => (
              <div
                key={i}
                className={styles.path}
                style={{ left: pct(s.offset), width: `max(1px, ${pct(s.duration)})` }}
              />
            ))}
        {marks?.map((m, i) => (
          <span key={i} className={styles.mark} style={{ left: pct(m.at) }} data-testid="apm-waterfall-error-mark" />
        ))}
        <span className={cx(styles.label, placement.inside && styles.labelInside)} style={placement.style}>
          {formatDuration(row.durationUs / 1000)}
        </span>
      </div>
    </div>
  );
}

/** The duration sits right of the bar, or left of it when the bar ends near the right edge. */
/** One line of the statement, whitespace collapsed (the full text is in the flyout). */
function dbPreview(statement: string): string {
  return statement.replace(/\s+/g, ' ').trim();
}

export function labelPosition(leftUs: number, durationUs: number, axisUs: number): LabelPlacement {
  const start = axisUs > 0 ? leftUs / axisUs : 0;
  const end = axisUs > 0 ? (leftUs + durationUs) / axisUs : 0;
  if (end <= LABEL_RIGHT_LIMIT) {
    return { inside: false, style: { left: `${end * 100}%`, paddingLeft: 6 } };
  }
  if (start >= LABEL_LEFT_ROOM) {
    return { inside: false, style: { right: `${(1 - start) * 100}%`, paddingRight: 6 } };
  }
  // A long bar from near the start: no room on either side (the label ran over the name column), so it sits
  // inside the bar's right end.
  return { inside: true, style: { right: `${(1 - end) * 100}%`, marginRight: 4 } };
}

function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) {
    return hex;
  }
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function getStyles(theme: GrafanaTheme2) {
  return {
    row: css({
      display: 'grid',
      gridTemplateColumns: 'minmax(220px, 38%) 1fr',
      height: 40,
      alignItems: 'center',
      borderBottom: `1px solid ${theme.colors.border.weak}`,
      cursor: 'pointer',
      '&:hover': { background: theme.colors.action.hover },
      '&:focus-visible': { outline: `2px solid ${theme.colors.primary.border}`, outlineOffset: -2 },
    }),
    selected: css({ background: theme.colors.action.selected }),
    focused: css({ boxShadow: `inset 3px 0 0 ${theme.colors.primary.main}` }),
    nameCol: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(0.5), minWidth: 0, overflow: 'hidden' }),
    toggle: css({
      display: 'inline-flex',
      alignItems: 'center',
      background: 'none',
      border: 0,
      color: theme.colors.text.secondary,
      cursor: 'pointer',
      padding: 0,
      flexShrink: 0,
    }),
    toggleSpacer: css({ width: 16, flexShrink: 0 }),
    count: css({ fontSize: theme.typography.bodySmall.fontSize, marginLeft: 2, minWidth: 14 }),
    dot: css({ width: 8, height: 8, borderRadius: '50%', flexShrink: 0 }),
    name: css({
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      fontWeight: theme.typography.fontWeightMedium,
    }),
    dbIcon: css({ color: theme.colors.text.secondary, flexShrink: 0 }),
    preview: css({
      color: theme.colors.text.secondary,
      fontFamily: theme.typography.fontFamilyMonospace,
      fontSize: theme.typography.bodySmall.fontSize,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      minWidth: 0,
      flex: '1 1 0',
    }),
    service: css({
      color: theme.colors.text.secondary,
      fontSize: theme.typography.bodySmall.fontSize,
      whiteSpace: 'nowrap',
      flexShrink: 0,
      paddingRight: theme.spacing(1),
    }),
    logs: css({
      color: theme.colors.text.secondary,
      flexShrink: 0,
      paddingRight: theme.spacing(0.5),
      display: 'inline-flex',
    }),
    timeCol: css({ position: 'relative', height: '100%', margin: theme.spacing(0, 2) }),
    bar: css({ position: 'absolute', top: (40 - BAR_HEIGHT) / 2, height: BAR_HEIGHT, borderRadius: 2 }),
    path: css({
      position: 'absolute',
      top: (40 - PATH_HEIGHT) / 2,
      height: PATH_HEIGHT,
      background: CRITICAL_PATH_COLOR,
    }),
    mark: css({
      position: 'absolute',
      top: (40 - MARK_SIZE) / 2,
      width: MARK_SIZE,
      height: MARK_SIZE,
      marginLeft: -MARK_SIZE / 2,
      background: ERROR_MARK_COLOR,
      border: `1px solid ${theme.colors.background.primary}`,
    }),
    label: css({
      position: 'absolute',
      top: 0,
      height: '100%',
      display: 'flex',
      alignItems: 'center',
      gap: theme.spacing(0.5),
      whiteSpace: 'nowrap',
      fontSize: theme.typography.bodySmall.fontSize,
    }),
    labelInside: css({
      height: 'auto',
      top: '50%',
      transform: 'translateY(-50%)',
      padding: theme.spacing(0, 0.5),
      borderRadius: theme.shape.radius.default,
      background: theme.colors.background.primary,
      boxShadow: theme.shadows.z1,
    }),
    viewError: css({ color: theme.colors.error.text, whiteSpace: 'nowrap' }),
    errorCell: css({
      display: 'inline-flex',
      alignItems: 'center',
      gap: theme.spacing(0.5),
      flexShrink: 0,
      marginLeft: theme.spacing(0.5),
      fontSize: theme.typography.bodySmall.fontSize,
    }),
  };
}
