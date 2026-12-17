import { fieldsAreStale, isRefreshingRows, rowsAreStale, showBlockingPlaceholder, viewDataKey } from '../_viewData';
import { EMPTY_COLUMN_MAPPING, SourceConfig } from '../../types';

const cfg = (logsTable: string, timestamp = 'Timestamp'): SourceConfig => ({
  datasourceUid: 'ds',
  database: 'default',
  logsTable,
  isOtel: false,
  columns: { ...EMPTY_COLUMN_MAPPING, timestamp },
});

describe('rows of another data view', () => {
  it('are stale after a switch to another table or column mapping, fresh for the same view', () => {
    const key = viewDataKey(cfg('a'));
    expect(rowsAreStale(key, cfg('a'))).toBe(false);
    expect(rowsAreStale(key, cfg('b'))).toBe(true);
    expect(rowsAreStale(key, cfg('a', 'ts'))).toBe(true);
  });
});

describe('fields of another data view', () => {
  it('are stale only when published for a different table', () => {
    expect(fieldsAreStale('ds:default:a', cfg('a'))).toBe(false);
    expect(fieldsAreStale('ds:default:a', cfg('b'))).toBe(true);
    expect(fieldsAreStale('', cfg('b'))).toBe(false);
  });
});

describe('stale-while-revalidate', () => {
  it('a re-run over existing rows refreshes in place, a first load blocks', () => {
    expect(isRefreshingRows(true, 50)).toBe(true);
    expect(isRefreshingRows(true, 0)).toBe(false);
    expect(isRefreshingRows(false, 50)).toBe(false);
    expect(showBlockingPlaceholder(true, false, 50, false)).toBe(false);
    expect(showBlockingPlaceholder(true, false, 0, false)).toBe(true);
    expect(showBlockingPlaceholder(false, true, 0, false)).toBe(true);
    expect(showBlockingPlaceholder(true, false, 0, true)).toBe(false);
  });
});
