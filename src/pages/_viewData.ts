/**
 * Which data view a set of results belongs to. Rows and discovered fields of the previous data view
 * must not render under the next one (wrong columns, wrong fields) while the new ones load.
 */
import { discoveryKey } from '../components/FieldsContext';
import { SourceConfig } from '../types';

/** Identifies the table plus the column mapping a result set was read with. */
export function viewDataKey(config: SourceConfig): string {
  return `${discoveryKey(config)}|${JSON.stringify(config.columns)}`;
}

/** True when results read with `rowsKey` belong to another view than `config`. */
export function rowsAreStale(rowsKey: string, config: SourceConfig): boolean {
  return rowsKey !== viewDataKey(config);
}

/** True when `fieldsFor` (the discovery key of the published fields) is another table than `config`'s. */
export function fieldsAreStale(fieldsFor: string, config: SourceConfig): boolean {
  return fieldsFor !== '' && fieldsFor !== discoveryKey(config);
}

/**
 * A re-run over rows that are already on screen (column add/remove, sort, filter, time range,
 * auto-refresh): the rows stay mounted, dimmed under the thin progress bar. The full "Running
 * query" placeholder is only for a first load, when there is nothing to keep.
 */
export function isRefreshingRows(loading: boolean, rowCount: number): boolean {
  return loading && rowCount > 0;
}

/** The grid shows its blocking placeholder only when it has no rows to keep on screen. */
export function showBlockingPlaceholder(loading: boolean, rowsStale: boolean, rowCount: number, invalidQuery: boolean): boolean {
  return (loading || rowsStale) && rowCount === 0 && !invalidQuery;
}
