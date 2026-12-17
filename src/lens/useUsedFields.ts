import { useEffect, useMemo, useState } from 'react';
import { TimeRange } from '@grafana/data';
import { runQueryRows } from '../data/runQuery';
import { FieldModel } from '../sql/fieldModel';
import { buildDiscoveryWindows, buildJsonPathTypeLookupQuery } from '../sql/introspection';
import { quoteDottedPath } from '../sql/queryBuilder';
import { SourceConfig } from '../types';
import { lookedUpField, usedFieldsOf } from './usedFields';

/**
 * The fields the chart uses that discovery has not published yet (see usedFields.ts): Map keys and
 * declared JSON paths at once, dynamic JSON paths after one bounded single-path lookup. While
 * `discovering` only; once the lists are in, the real fields take over (these are dropped when
 * the field is known).
 */
export function useUsedFields(
  config: SourceConfig,
  timeRange: TimeRange,
  lens: unknown,
  fields: FieldModel[],
  tableKey: string,
  discovering: boolean
): FieldModel[] {
  const { ready, lookups } = useMemo(() => usedFieldsOf(lens, fields), [lens, fields]);
  const [found, setFound] = useState<Record<string, FieldModel>>({});
  const [tried, setTried] = useState<Record<string, true>>({});
  const todo = discovering
    ? lookups.filter((l) => !found[`${tableKey}|${l.expr}`] && !tried[`${tableKey}|${l.expr}`])
    : [];
  const todoKey = todo.map((l) => l.expr).join('\u0000');
  useEffect(() => {
    if (todo.length === 0 || !config.datasourceUid) {
      return;
    }
    let cancelled = false;
    const windows = buildDiscoveryWindows(config, timeRange.to.valueOf() - timeRange.from.valueOf());
    for (const l of todo) {
      const key = `${tableKey}|${l.expr}`;
      void (async () => {
        let type: string | undefined;
        try {
          for (const conditions of windows) {
            const rows = await runQueryRows({
              datasourceUid: config.datasourceUid,
              sql: buildJsonPathTypeLookupQuery(config, quoteDottedPath(l.column, l.path), {
                table: config.logsTable,
                conditions,
              }),
              timeRange,
              op: 'jsonPaths',
            });
            if (rows.length > 0) {
              type = String(rows[0]['t'] ?? '');
              break;
            }
          }
        } catch {
          // The column's full path list still decides.
        }
        if (cancelled) {
          return;
        }
        const f = type !== undefined ? lookedUpField(l, type === 'None' ? undefined : type) : undefined;
        if (f) {
          setFound((p) => ({ ...p, [key]: f }));
        }
        setTried((p) => ({ ...p, [key]: true }));
      })();
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todoKey, tableKey]);
  return useMemo(() => {
    const known = new Set(fields.map((f) => f.sqlExpr));
    const out = new Map<string, FieldModel>();
    for (const f of [...ready, ...lookups.map((l) => found[`${tableKey}|${l.expr}`]).filter(Boolean)] as FieldModel[]) {
      if (!known.has(f.sqlExpr)) {
        out.set(f.sqlExpr, f);
      }
    }
    return [...out.values()];
  }, [ready, lookups, found, fields, tableKey]);
}
