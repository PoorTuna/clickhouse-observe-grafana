import { dateTime } from '@grafana/data';
import { FieldModel } from '../../sql/fieldModel';
import { buildFieldIndex } from '../../sql/fields';
import { buildMapKeyField } from '../../sql/keys';
import { jsonPathField } from '../../sql/jsonPaths';
import { OTEL_COLUMN_MAPPING, SourceConfig } from '../../types';
import { buildLensPanel } from '../panelExport';
import { lensFieldsPending, LensState, sanitizeLens } from '../state';
import { lookedUpField, usedFieldsOf } from '../usedFields';

const config: SourceConfig = {
  datasourceUid: 'ds',
  database: 'default',
  logsTable: 'spec_logs',
  isOtel: true,
  sequentialConsistency: false,
  columns: { ...OTEL_COLUMN_MAPPING, partitionTimestamp: '-' },
};
const col = (name: string, type: FieldModel['type'], rawType: string): FieldModel => ({
  id: `col:${name}`,
  name,
  displayName: name,
  sqlExpr: name,
  type,
  source: 'column',
  rawType,
});
const columns = [
  col('Timestamp', 'time', 'DateTime64(9)'),
  col('LogAttributes', 'map', 'Map(LowCardinality(String), String)'),
  col('Payload', 'json', 'JSON(user.id UInt32)'),
];
const KEY = "LogAttributes['http.method']";
const lens: LensState = {
  chartType: 'bar',
  buckets: [{ kind: 'terms', id: 'b0', field: KEY, label: 'http.method', size: 5 }],
  metrics: [{ kind: 'metric', id: 'm0', op: 'count' }],
};
const range = { from: dateTime(0), to: dateTime(3_600_000), raw: { from: 'now-1h', to: 'now' } };
const panelOf = (fields: FieldModel[]) =>
  buildLensPanel(lens, config, ['Timestamp >= $__fromTime'], range, {
    id: 1,
    gridPos: { x: 0, y: 0, w: 12, h: 8 },
    index: buildFieldIndex(fields),
  });

describe('R11 lens: fields the chart uses before discovery lists them', () => {
  it('a Map key is built from the column type and the chart is not pending', () => {
    const { ready, lookups } = usedFieldsOf(lens, columns);
    expect(lookups).toEqual([]);
    expect(ready.map((f) => f.sqlExpr)).toEqual([KEY]);
    const allowed = new Set([...columns, ...ready].map((f) => f.sqlExpr));
    expect(lensFieldsPending(true, true, lens, allowed)).toBe(false);
    // Without it, discovery still running keeps the chart pending.
    expect(lensFieldsPending(true, true, lens, new Set(columns.map((f) => f.sqlExpr)))).toBe(true);
  });

  it('the saved panel is identical to the one saved after the full load', () => {
    const { ready } = usedFieldsOf(lens, columns);
    const full = [...columns, buildMapKeyField('LogAttributes', { key: 'http.method' }, columns[1].rawType)];
    expect(JSON.stringify(panelOf([...columns, ...ready]))).toEqual(JSON.stringify(panelOf(full)));
    expect(sanitizeLens(lens, new Set(full.map((f) => f.sqlExpr)))).toBe(lens);
  });

  it('a declared JSON path is built at once; a dynamic one needs a lookup, confirmed by its type', () => {
    const declared: LensState = { ...lens, buckets: [{ kind: 'terms', id: 'b0', field: 'Payload.user.id', label: 'x', size: 5 }] };
    expect(usedFieldsOf(declared, columns).ready.map((f) => f.sqlExpr)).toEqual(['Payload.user.id']);
    const dyn = jsonPathField('Payload', 'req.ms', undefined, ['Int64']);
    const dynLens: LensState = { ...lens, buckets: [{ kind: 'terms', id: 'b0', field: dyn.sqlExpr, label: 'x', size: 5 }] };
    const { ready, lookups } = usedFieldsOf(dynLens, columns);
    expect(ready).toEqual([]);
    expect(lookups).toHaveLength(1);
    expect(lookedUpField(lookups[0], 'Int64')).toEqual(dyn);
    // A type that does not produce the lens's own expression is not accepted.
    expect(lookedUpField(lookups[0], 'String')).toBeUndefined();
  });

  it('text that is not a Map key / JSON path of a known column is ignored', () => {
    const bad: LensState = {
      ...lens,
      buckets: [{ kind: 'terms', id: 'b0', field: "Other['x'] ; DROP TABLE t", label: 'x', size: 5 }],
    };
    expect(usedFieldsOf(bad, columns)).toEqual({ ready: [], lookups: [] });
    const inj: LensState = { ...lens, buckets: [{ kind: 'terms', id: 'b0', field: "LogAttributes['a'] OR 1=1 --", label: 'x', size: 5 }] };
    expect(usedFieldsOf(inj, columns).ready).toEqual([]);
  });
});
