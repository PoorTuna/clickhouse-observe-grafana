/**
 * Document column on by default: the default grid layout (view columns + Document last), its short
 * link form, new fields landing before Document, and the full-row shape of a grid row loaded with `*`.
 */
import { defaultGridColumns, DOCUMENT_COLUMN, isDefaultGridLayout, sanitizeColumns } from '../../data/columns';
import { fullRowFromGrid, isFullRow, markFullRows } from '../../data/documentRow';
import { logsQueryReducer } from '../_logsQueryReducer';
import { CORE_ALIAS } from '../../sql/queryBuilder';
import { DEFAULT_LOGS_QUERY_STATE, EMPTY_COLUMN_MAPPING, SelectedColumn, SourceConfig } from '../../types';

const config: SourceConfig = {
  datasourceUid: 'test',
  database: 'default',
  logsTable: 'otel_logs',
  isOtel: true,
  columns: { ...EMPTY_COLUMN_MAPPING, timestamp: 'Timestamp', body: 'Body', severity: 'SeverityText', serviceName: 'ServiceName' },
};
const bare: SourceConfig = { ...config, columns: { ...EMPTY_COLUMN_MAPPING } };
const field: SelectedColumn = { id: 'col:Host', key: 'fld_Host', sqlExpr: 'Host', displayName: 'Host', type: 'string', isCore: false };

describe('defaultGridColumns', () => {
  it('is the view defaults plus Document last', () => {
    expect(defaultGridColumns(config).map((c) => c.id)).toEqual(['timestamp', 'severity', 'serviceName', 'body', '__document']);
  });
  it('is Document alone for a view with no mapped columns', () => {
    expect(defaultGridColumns(bare)).toEqual([DOCUMENT_COLUMN]);
  });
  it('recognises the default layout only without widths and in order', () => {
    const d = defaultGridColumns(config);
    expect(isDefaultGridLayout(d, config)).toBe(true);
    expect(isDefaultGridLayout(d.slice(0, -1), config)).toBe(false);
    expect(isDefaultGridLayout([{ ...d[0], width: 100 }, ...d.slice(1)], config)).toBe(false);
  });
  it('survives sanitizeColumns, and a list without Document stays without', () => {
    const d = defaultGridColumns(config);
    expect(sanitizeColumns(d, config).map((c) => c.id)).toEqual(d.map((c) => c.id));
    expect(sanitizeColumns(d.slice(0, -1), config).some((c) => c.id === '__document')).toBe(false);
  });
});

describe('reducer with Document', () => {
  const base = { ...DEFAULT_LOGS_QUERY_STATE, columns: [] };
  it('adds a field before a trailing Document', () => {
    const cols = defaultGridColumns(config);
    const next = logsQueryReducer(base, { type: 'ADD_COLUMN', col: field, columns: cols });
    expect(next.columns.map((c) => c.id)).toEqual(['timestamp', 'severity', 'serviceName', 'body', 'col:Host', '__document']);
  });
  it('removing Document leaves the rest, not the defaults', () => {
    const cols = defaultGridColumns(config);
    const next = logsQueryReducer(base, { type: 'REMOVE_COLUMN', id: '__document', columns: cols });
    expect(next.columns.map((c) => c.id)).toEqual(['timestamp', 'severity', 'serviceName', 'body']);
  });
});

describe('full row from a grid row', () => {
  const grid = {
    Timestamp: '2026-01-01', Body: 'b', LogAttributes: { a: '1' },
    [CORE_ALIAS.timestamp]: 1, [CORE_ALIAS.body]: 'b', [CORE_ALIAS.severity]: 'x', [CORE_ALIAS.serviceName]: 's', [CORE_ALIAS.traceId]: 't',
    __part: 'p', __part_offset: '1', fld_Host: 'h',
  };
  it('drops internal aliases but keeps table columns and extra column aliases', () => {
    expect(fullRowFromGrid(grid, config)).toEqual({ Timestamp: '2026-01-01', Body: 'b', LogAttributes: { a: '1' }, fld_Host: 'h' });
  });
  it('marks rows by identity', () => {
    const r = { a: 1 };
    expect(isFullRow(r)).toBe(false);
    markFullRows([r]);
    expect(isFullRow(r)).toBe(true);
    expect(isFullRow({ ...r })).toBe(false);
  });
});
