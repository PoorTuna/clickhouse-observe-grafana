import { canEditApmSettings } from '../settingsStore';
import { OTEL_COLUMN_MAPPING, SourceConfig } from '../../types';
import { groupById, groupCondition, groupError, groupMembers, groupQueryError, ServiceGroup, visibleGroups } from '../serviceGroups';
import { ApmSettings } from '../settings';

const config: SourceConfig = {
  datasourceUid: 'ds',
  database: 'otel',
  logsTable: 'otel_traces',
  isOtel: true,
  columns: { ...OTEL_COLUMN_MAPPING, partitionTimestamp: '-' },
};

const group = (id: string, name: string, createdAt: string, description?: string): ServiceGroup => ({
  id,
  name,
  description,
  createdAt,
  color: '#6092C0',
  query: 'ServiceName:checkout',
});

describe('service group query', () => {
  it('compiles KQL to a parenthesised condition', () => {
    const sql = groupCondition({ query: 'ServiceName:checkout or ServiceName:payment' }, config);
    expect(sql.startsWith('(') && sql.endsWith(')')).toBe(true);
    expect(sql).toContain("'checkout'");
    expect(sql).toContain("'payment'");
    expect(sql).toMatch(/OR/i);
  });

  it('reports an empty or unparsable query', () => {
    expect(groupQueryError('', config)).toMatch(/Enter a query/);
    expect(groupQueryError('ServiceName:(', config)).not.toBeNull();
    expect(groupQueryError('ServiceName:checkout', config)).toBeNull();
  });

  it('validates name and colour', () => {
    expect(groupError({ name: ' ', color: '#112233' })).toMatch(/name/);
    expect(groupError({ name: 'a', color: 'red' })).toMatch(/hex/);
    expect(groupError({ name: 'a', color: '#112233' })).toBeNull();
  });
});

describe('service group matching and listing', () => {
  it('keeps the inventory rows whose service is a member', () => {
    const rows = [{ service: 'a' }, { service: 'b' }, { service: 'c' }];
    expect(groupMembers(rows, new Set(['c', 'a']))).toEqual([{ service: 'a' }, { service: 'c' }]);
  });

  it('filters by name or description and sorts', () => {
    const groups = [group('1', 'Zeta', '2026-01-01', 'shop'), group('2', 'Alpha', '2026-02-01')];
    expect(visibleGroups(groups, '', 'recent').map((g) => g.id)).toEqual(['2', '1']);
    expect(visibleGroups(groups, '', 'alphabetical').map((g) => g.id)).toEqual(['2', '1']);
    expect(visibleGroups(groups, 'SHOP', 'recent').map((g) => g.id)).toEqual(['1']);
    expect(visibleGroups(groups, 'nope', 'recent')).toEqual([]);
  });

  it('finds a group by the URL id', () => {
    const groups = [group('1', 'A', '')];
    expect(groupById(groups, '1')?.name).toBe('A');
    expect(groupById(groups, 'x')).toBeUndefined();
    expect(groupById(undefined, '1')).toBeUndefined();
    expect(groupById(groups, undefined)).toBeUndefined();
  });
});

describe('settings round-trip', () => {
  it('survives JSON storage unchanged', () => {
    const settings: ApmSettings = {
      serviceGroups: [group('1', 'A', '2026-01-01', 'd')],
      customLinks: [{ id: 'l', label: 'L', url: 'https://x/{{trace.id}}', filters: [{ key: 'service.name', value: 'a' }] }],
    };
    expect(JSON.parse(JSON.stringify(settings))).toEqual(settings);
  });
});

describe('service group editing permission (decision P16)', () => {
  it('is Admin-only: the plugin settings Grafana stores groups in are Admin-writable', () => {
    expect(canEditApmSettings('Admin')).toBe(true);
    expect(canEditApmSettings('Editor')).toBe(false);
    expect(canEditApmSettings('Viewer')).toBe(false);
    expect(canEditApmSettings(undefined)).toBe(false);
  });
});
