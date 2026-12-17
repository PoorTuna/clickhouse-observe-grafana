import React, { useEffect, useMemo, useRef, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2, TimeRange } from '@grafana/data';
import { Icon, useStyles2, useTheme2, Portal } from '@grafana/ui';
import { FieldModel } from '../../sql/fieldModel';
import { fieldMarkerIcon, fieldSourceBadge, fieldTypeTooltip } from './fieldIcons';
import { fieldTypeColor } from './fieldTypeColors';
import { FieldStatsPopover } from './FieldStatsPopover';
import { FieldKeysPopover } from './FieldKeysPopover';
import { FilterPill, LogsQueryState } from '../../types';
import { copyToClipboard, fieldActions } from '../../actions/registry';
import { FIELD_DRAG_MIME } from '../../constants';
import { usePopoverDialog } from '../a11y/dialog';

interface FieldItemProps {
  field: FieldModel;
  isSelected: boolean;
  queryState: LogsQueryState;
  timeRange: TimeRange;
  onToggleColumn: (field: FieldModel) => void;
  onAddFilter: (f: FilterPill) => void;
  onSetBreakdown?: (field: FieldModel) => void;
  onVisualize?: (field: FieldModel) => void;
  /** sqlExpr → display name of the core grid column already showing that expression. */
  coreShownAs?: Map<string, string>;
  /** Ids pinned into "Popular fields" by hand, and the toggle (omitted: no pin action). */
  pinnedIds?: Set<string>;
  /** Ids pinned by the admin in the data view config: always listed first, locked for the user. */
  adminPinnedIds?: Set<string>;
  /** `viaKeyboard`: the toggle was activated from the keyboard (focus follows the row). */
  onTogglePin?: (field: FieldModel, viaKeyboard: boolean) => void;
  /** The pointer left the row (or its popover closed): a held pin move may now happen. */
  onRowRelease?: (fieldId: string) => void;
}

export function FieldItem({
  field,
  isSelected,
  queryState,
  timeRange,
  onToggleColumn,
  onAddFilter,
  onSetBreakdown,
  onVisualize,
  coreShownAs,
  pinnedIds,
  adminPinnedIds,
  onTogglePin,
  onRowRelease,
}: FieldItemProps) {
  const isLocked = !!adminPinnedIds?.has(field.id);
  const isPinned = isLocked || !!pinnedIds?.has(field.id);
  // e.g. the Body field while the core "Message" column shows Body: adding it would duplicate it.
  const shownAs = isSelected ? undefined : coreShownAs?.get(field.sqlExpr);
  const styles = useStyles2(getStyles);
  const theme = useTheme2();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverPos, setPopoverPos] = useState({ top: 0, left: 0 });
  // Set once the user clicks a key inside FieldKeysPopover — swaps this popover's content from the
  // key-browse list to FieldStatsPopover for that leaf key, in place (same Portal/position, no
  // second popover layer). Reset whenever the popover closes/reopens so it always starts back at
  // the key list, not wherever the user last drilled into.
  const [drillField, setDrillField] = useState<FieldModel | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLButtonElement>(null);

  const icon = fieldMarkerIcon(field);
  // R5-JSON (#7): Map vs JSON columns and their keys / paths are labelled, and the row's hover text
  // carries the ClickHouse type.
  const sourceBadge = fieldSourceBadge(field);
  // On the icon, name and badge (the whole label), so the row keeps its sqlExpr title.
  const typeTooltip = fieldTypeTooltip(field);
  // Map *container* columns get the on-demand key-browse popover instead of top-values — there's
  // nothing to show "top values" of for a container column itself. JSON containers are not
  // browsable here: their paths are discovered up front (FieldsContext Phase C) and rendered as
  // ordinary field rows, and the container row itself never reaches the list (FieldSidebar).
  const isKeyBrowsable = field.source === 'column' && field.type === 'map';

  const openPopover = () => {
    if (rowRef.current) {
      const rect = rowRef.current.getBoundingClientRect();
      const POPOVER_W = 348;
      const POPOVER_H = 400; // conservative estimate

      // Prefer right of field row; flip left if it would overflow viewport
      const left =
        rect.right + 8 + POPOVER_W > window.innerWidth
          ? Math.max(8, rect.left - POPOVER_W - 8)
          : rect.right + 8;

      // Clamp top so popover doesn't go below viewport
      const top = Math.min(rect.top, Math.max(8, window.innerHeight - POPOVER_H - 8));

      setPopoverPos({ top, left });
    }
    setDrillField(null);
    setPopoverOpen(true);
  };

  // Breakdown from either popover (field or drilled Map key), then close it.
  const onBreakdownAndClose = useMemo(
    () =>
      onSetBreakdown
        ? (f: FieldModel) => {
            onSetBreakdown(f);
            setPopoverOpen(false);
          }
        : undefined,
    [onSetBreakdown]
  );

  // A pin toggled from the popover keeps the row where it is until the popover closes.
  useEffect(() => {
    if (!popoverOpen) {
      onRowRelease?.(field.id);
    }
  }, [popoverOpen, onRowRelease, field.id]);

  const existsActions = useMemo(
    () => fieldActions({ field: field.sqlExpr }, { addFilter: onAddFilter, copyText: copyToClipboard }),
    [field.sqlExpr, onAddFilter]
  );

  return (
    <>
      <div
        ref={rowRef}
        className={`${styles.row} field-item-row ${isSelected ? styles.rowSelected : ''}`}
        title={field.sqlExpr}
        onClick={openPopover}
        onMouseLeave={() => onRowRelease?.(field.id)}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(FIELD_DRAG_MIME, field.id);
          e.dataTransfer.effectAllowed = 'copy';
        }}
      >
        <Icon
          name={icon as any}
          size="xs"
          className={`${styles.typeIcon} ${sourceBadge ? 'field-item-source' : ''}`}
          data-source={sourceBadge ?? undefined}
          style={{ color: fieldTypeColor(theme, field.type) }}
          title={typeTooltip}
        />
        {/* SHARED-A11Y-01: the keyboard way into the field popover (a click bubbles to the row). */}
        <button
          ref={previewRef}
          type="button"
          className={`${styles.name} ${styles.nameBtn} field-item-name`}
          aria-label={`Preview ${field.displayName}: ${field.type}`}
          aria-haspopup="dialog"
          aria-expanded={popoverOpen}
          title={typeTooltip}
        >
          {field.displayName}
        </button>
        <div className={`${styles.actions} field-item-actions`}>
          {existsActions.map((a) => (
            <button
              key={a.id}
              className={styles.actionBtn}
              title={a.tooltip}
              aria-label={a.ariaLabel}
              onClick={(e) => {
                e.stopPropagation();
                a.run();
              }}
            >
              <Icon name={a.icon} size="xs" />
            </button>
          ))}
          {shownAs ? (
            <span
              className={`${styles.actionBtn} ${styles.actionBtnActive}`}
              title={`Already shown as the ${shownAs} column`}
              aria-label={`${field.displayName} is shown as the ${shownAs} column`}
              role="img"
            >
              <Icon name="check" size="xs" />
            </span>
          ) : (
            <button
              className={`${styles.actionBtn} ${isSelected ? styles.actionBtnActive : ''}`}
              title={isSelected ? 'Remove from table' : 'Add field as column'}
              aria-label={isSelected ? `Remove ${field.displayName} column` : `Add ${field.displayName} as column`}
              onClick={(e) => { e.stopPropagation(); onToggleColumn(field); }}
            >
              <Icon name={isSelected ? 'minus' : 'plus'} size="xs" />
            </button>
          )}
        </div>
        {/* Fixed pin slot (always reserved, so nothing shifts): the mark while pinned, the toggle in
            the same place on hover / focus. Admin pins show a lock and cannot be toggled. */}
        <span className={styles.pinSlot}>
          {isLocked ? (
            <span
              className={`${styles.pinBtn} ${styles.pinBtnOn}`}
              role="img"
              aria-label={`${field.displayName} is pinned by admin`}
              title="Pinned by admin"
              data-pin-for={field.id}
            >
              <Icon name="lock" size="xs" />
            </span>
          ) : (
            onTogglePin && (
              <button
                type="button"
                className={`${styles.pinBtn} ${isPinned ? styles.pinBtnOn : ''} field-item-pin`}
                title={isPinned ? 'Remove from popular fields' : 'Add to popular fields'}
                aria-label={isPinned ? `Remove ${field.displayName} from popular fields` : `Add ${field.displayName} to popular fields`}
                aria-pressed={isPinned}
                data-pin-for={field.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePin(field, e.detail === 0);
                }}
              >
                <Icon name="gf-pin" size="xs" />
              </button>
            )
          )}
        </span>
      </div>

      {popoverOpen && (
        <Portal>
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
            }}
            onClick={() => setPopoverOpen(false)}
          >
            <FieldPopoverDialog
              label={field.displayName}
              pos={popoverPos}
              onClose={() => setPopoverOpen(false)}
              returnFocus={() => previewRef.current}
            >
              {isKeyBrowsable && !drillField && (
                <FieldKeysPopover
                  field={field}
                  queryState={queryState}
                  timeRange={timeRange}
                  onSelectKey={setDrillField}
                  onAddColumn={(leaf) => {
                    onToggleColumn(leaf);
                    setPopoverOpen(false);
                  }}
                />
              )}
              {isKeyBrowsable && drillField && (
                <>
                  {/* The back link lives inside the panel (it used to float above it, drawn over
                      the grid as a stray label). */}
                  <FieldStatsPopover
                    back={{ label: field.displayName, onBack: () => setDrillField(null) }}
                    field={drillField}
                    queryState={queryState}
                    timeRange={timeRange}
                    isSelected={false}
                    onSetBreakdown={onBreakdownAndClose}
                    onVisualize={onVisualize}
                    onAddFilter={(f) => {
                      onAddFilter(f);
                      setPopoverOpen(false);
                    }}
                    onAddColumn={() => {
                      onToggleColumn(drillField);
                      setPopoverOpen(false);
                    }}
                  />
                </>
              )}
              {!isKeyBrowsable && (
                <FieldStatsPopover
                  field={field}
                  pin={onTogglePin ? { pinned: isPinned, locked: isLocked, onToggle: () => onTogglePin(field, false) } : undefined}
                  queryState={queryState}
                  timeRange={timeRange}
                  isSelected={isSelected}
                  onSetBreakdown={onBreakdownAndClose}
                  onVisualize={onVisualize}
                  onAddFilter={(f) => {
                    onAddFilter(f);
                    setPopoverOpen(false);
                  }}
                  onAddColumn={() => {
                    onToggleColumn(field);
                    setPopoverOpen(false);
                  }}
                />
              )}
            </FieldPopoverDialog>
          </div>
        </Portal>
      )}
    </>
  );
}

/**
 * The virtual Document entry of the field list: not a discovered field (no stats, filters or pins),
 * only the add / remove column toggle, with the same accessible names as other fields.
 */
export function DocumentFieldItem({ isSelected, onToggle }: { isSelected: boolean; onToggle: () => void }) {
  const styles = useStyles2(getStyles);
  return (
    <div
      className={`${styles.row} ${isSelected ? styles.rowSelected : ''}`}
      data-testid="field-item-document"
      title="Every field of the row"
      onClick={onToggle}
    >
      <Icon name="file-alt" size="xs" className={styles.typeIcon} />
      <span className={`${styles.name} field-item-name`}>Document</span>
      <div className={`${styles.actions} field-item-actions`}>
        <button
          className={`${styles.actionBtn} ${isSelected ? styles.actionBtnActive : ''}`}
          title={isSelected ? 'Remove from table' : 'Add field as column'}
          aria-label={isSelected ? 'Remove Document column' : 'Add Document as column'}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          <Icon name={isSelected ? 'minus' : 'plus'} size="xs" />
        </button>
      </div>
    </div>
  );
}

/** The positioned field popover as a dialog (SHARED-A11Y-01): hint, Escape, focus in and back. */
function FieldPopoverDialog({
  label,
  pos,
  onClose,
  returnFocus,
  children,
}: {
  label: string;
  pos: { top: number; left: number };
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { dialogProps, hint } = usePopoverDialog(ref, { onClose, returnFocus });
  return (
    <div
      ref={ref}
      {...dialogProps}
      aria-label={label}
      style={{ position: 'fixed', top: pos.top, left: pos.left, zIndex: 10000, outline: 'none' }}
      onClick={(e) => e.stopPropagation()}
    >
      {hint}
      {children}
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  nameBtn: css`
    background: transparent;
    border: none;
    padding: 0;
    min-width: 0;
    text-align: left;
    cursor: pointer;
  `,
  row: css`
    position: relative;
    display: flex;
    align-items: center;
    gap: ${theme.spacing(0.75)};
    padding: ${theme.spacing(0.75)} ${theme.spacing(0.75)};
    border-radius: ${theme.shape.radius.default};
    cursor: pointer;
    &:hover {
      background: ${theme.colors.action.hover};
    }
    &:hover .field-item-actions,
    &:focus-within .field-item-actions {
      opacity: 1;
      pointer-events: auto;
    }
    /* No layout shift on hover: the name keeps its width and the revealed actions sit over its tail,
     * which fades out under them (a mask, so no background colour has to match the row). */
    &:hover .field-item-name,
    &:focus-within .field-item-name {
      -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 104px), transparent calc(100% - 84px));
      mask-image: linear-gradient(to right, #000 calc(100% - 104px), transparent calc(100% - 84px));
    }
    &:hover .field-item-pin,
    & .field-item-pin:focus-visible {
      opacity: 1;
    }
  `,
  rowSelected: css`
    background: ${theme.colors.action.selected};
  `,
  pinSlot: css`
    flex: 0 0 22px;
    width: 22px;
    height: 22px;
    display: flex;
    align-items: center;
    justify-content: center;
  `,
  pinBtn: css`
    width: 22px;
    height: 22px;
    padding: 0;
    border: none;
    background: transparent;
    border-radius: ${theme.shape.radius.default};
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: ${theme.colors.text.secondary};
    opacity: 0;
    &:hover {
      background: ${theme.colors.action.focus};
      color: ${theme.colors.text.primary};
    }
  `,
  pinBtnOn: css`
    opacity: 1;
    color: ${theme.colors.primary.text};
  `,
  typeIcon: css`
    flex-shrink: 0;
  `,
  name: css`
    flex: 1;
    font-size: ${theme.typography.body.fontSize};
    color: ${theme.colors.text.primary};
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ${theme.typography.fontFamilyMonospace};
  `,
  // Absolutely positioned (not a flex sibling of .name) so it doesn't permanently reserve layout
  // width on every row — that reserved-but-invisible space was silently stealing room from the
  // field name, truncating it far earlier than the sidebar's actual available width. The
  // ".field-item-name:hover" rule above reserves this same width back via padding, but only while
  // actions are actually shown, so this never overlaps the name text.
  actions: css`
    position: absolute;
    top: 50%;
    right: calc(${theme.spacing(0.75)} + 24px); /* left of the pin slot */
    transform: translateY(-50%);
    display: flex;
    gap: 2px;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.1s;
  `,
  actionBtn: css`
    background: transparent;
    border: none;
    cursor: pointer;
    padding: 1px 3px;
    border-radius: ${theme.shape.radius.default};
    color: ${theme.colors.text.secondary};
    display: flex;
    align-items: center;
    &:hover {
      background: ${theme.colors.action.focus};
      color: ${theme.colors.text.primary};
    }
  `,
  actionBtnActive: css`
    color: ${theme.colors.primary.text};
  `,
});
