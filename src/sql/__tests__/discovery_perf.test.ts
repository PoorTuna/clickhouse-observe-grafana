import { buildFieldIndex, resolveField } from '../fields';
import {
  buildJsonPathsQuery,
  buildJsonPathsSampleQuery,
  buildJsonPathTypesSampleQuery,
  isSettingsRejection,
  parseMaxDynamicPaths,
  shouldSamplePaths,
} from '../introspection';
import { DEFAULT_SOURCE_CONFIG } from '../../types';
import { FieldModel } from '../fieldModel';

const config = { ...DEFAULT_SOURCE_CONFIG, database: 'default', logsTable: 't' };

describe('discovery tuning', () => {
  it('sends max_threads on the path list and the sample, and a memory guard on the sample only', () => {
    const list = buildJsonPathsQuery(config, 'Payload', { table: 't' });
    expect(list).toContain('max_threads = 8');
    expect(list).not.toContain('max_memory_usage');
    expect(list).not.toMatch(/WHERE|LIMIT/);
    expect(buildJsonPathTypesSampleQuery(config, 'Payload', { table: 't' })).toMatch(/max_threads = 8.*max_memory_usage/s);
  });

  it('leaves the settings out for the retry', () => {
    expect(buildJsonPathsQuery(config, 'Payload', { table: 't', tuning: false })).not.toContain('max_threads');
  });

  it('a data view setting overrides the tuning', () => {
    const q = buildJsonPathsQuery({ ...config, extraQuerySettings: 'max_threads = 2' }, 'Payload', { table: 't' });
    expect(q).toContain('max_threads = 2');
    expect(q).not.toContain('max_threads = 8');
  });

  it('recognises settings rejections only', () => {
    expect(isSettingsRejection("Code: 164. DB::Exception: Cannot modify 'max_threads' setting in readonly mode")).toBe(true);
    expect(isSettingsRejection('Code: 452. DB::Exception: Setting max_threads should not be changed')).toBe(true);
    expect(isSettingsRejection('Code: 159. Timeout exceeded')).toBe(false);
  });
});

describe('sampled path list', () => {
  it('reads a LIMIT subquery with no WHERE', () => {
    const q = buildJsonPathsSampleQuery(config, 'Payload', { table: 't' });
    expect(q).toContain('distinctJSONPaths(Payload)');
    expect(q).toContain('LIMIT 5000');
    expect(q).not.toContain('WHERE');
  });

  it('is used only for a big table whose paths overflow max_dynamic_paths', () => {
    expect(parseMaxDynamicPaths('JSON(max_dynamic_paths=8)')).toBe(8);
    expect(parseMaxDynamicPaths('JSON')).toBe(1024);
    expect(shouldSamplePaths(50_000_000, 400, 8)).toBe(true);
    expect(shouldSamplePaths(50_000_000, 400, 1024)).toBe(false);
    expect(shouldSamplePaths(100_000, 400, 8)).toBe(false);
    expect(shouldSamplePaths(undefined, 400, 8)).toBe(false);
  });
});

describe('a JSON path that is not listed still resolves', () => {
  const payload: FieldModel = { id: 'col:Payload', name: 'Payload', displayName: 'Payload', sqlExpr: 'Payload', type: 'json', source: 'column', rawType: 'JSON' };
  const index = buildFieldIndex([payload]);

  it('resolves <jsonColumn>.<path> as a bare dynamic path', () => {
    const r = resolveField('Payload.rare.attr', config, index);
    expect(r?.sqlExpr).toBe('Payload.rare.attr');
    expect(r?.kind).toBe('json');
    expect(r?.dynamic).toBe(true);
  });

  it('quotes odd segments and refuses quotes, backticks', () => {
    expect(resolveField('Payload.a-b.c', config, index)?.sqlExpr).toBe('Payload."a-b".c');
    expect(resolveField("Payload.a'b", config, index)).toBeNull();
    expect(resolveField('Payload.a`b', config, index)).toBeNull();
  });
});
