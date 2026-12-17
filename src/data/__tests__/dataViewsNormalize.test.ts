import { loadPersonalViews, migrateLegacyConfig, savePersonalView } from '../dataViews';
import { loadPruneHint, savePruneHint } from '../pruneHints';
import { DEFAULT_SOURCE_CONFIG } from '../../types';

const KEY = 'poortuna-clickhouse-observe:data-views';

describe('views from any store have one shape', () => {
  beforeEach(() => localStorage.clear());

  it('fills missing columns, sets the origin and reads a text timeout', () => {
    const view = { id: 'a', name: 'a', columns: { timestamp: 'ts' }, queryTimeoutSeconds: '40' };
    const [v] = migrateLegacyConfig({ dataViews: [view] } as never);
    expect(v).toMatchObject({ origin: 'shared', queryTimeoutSeconds: 40, columns: { timestamp: 'ts', serviceName: '' } });
  });

  it('a malformed entry does not cost the other personal views', () => {
    localStorage.setItem(KEY, JSON.stringify([{ ...DEFAULT_SOURCE_CONFIG, id: 'a', name: 'a' }, null]));
    expect(loadPersonalViews().map((v) => v.id)).toEqual(['a']);
    savePersonalView({ ...DEFAULT_SOURCE_CONFIG, name: 'b' });
    expect(loadPersonalViews().map((v) => v.name)).toEqual(['a', 'b']);
  });
});

describe('prune hints', () => {
  it('round-trips, clears, and rejects anything but an identifier', () => {
    expect(loadPruneHint('k')).toBeUndefined();
    savePruneHint('k', { column: 'day', widenSeconds: 172800 });
    expect(loadPruneHint('k')).toEqual({ column: 'day', widenSeconds: 172800 });
    savePruneHint('k', null);
    expect(loadPruneHint('k')).toBeNull();
    savePruneHint('k', { column: '1=1 OR x', widenSeconds: 1 });
    expect(loadPruneHint('k')).toBeUndefined();
  });
});

describe('popularFields', () => {
  beforeEach(() => localStorage.clear());

  it('is sanitized on load: strings only, de-duplicated, bounded; empty is dropped', () => {
    const junk = [1, null, '', 'a', 'a', 'b', 'x'.repeat(500), { id: 'c' }];
    const many = Array.from({ length: 200 }, (_, i) => `f${i}`);
    const [v, w, e] = migrateLegacyConfig({
      dataViews: [
        { id: 'a', name: 'a', popularFields: junk },
        { id: 'b', name: 'b', popularFields: many },
        { id: 'c', name: 'c', popularFields: 'nope' },
      ],
    } as never);
    expect(v.popularFields).toEqual(['a', 'b']);
    expect(w.popularFields).toHaveLength(50);
    expect(e).not.toHaveProperty('popularFields');
  });

  it('round-trips through the personal store in order', () => {
    savePersonalView({ ...DEFAULT_SOURCE_CONFIG, name: 'p', popularFields: ['Z', 'A'] });
    expect(loadPersonalViews()[0].popularFields).toEqual(['Z', 'A']);
  });
});
