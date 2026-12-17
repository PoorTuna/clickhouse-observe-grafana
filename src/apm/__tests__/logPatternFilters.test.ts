import { parsePatternFilters, serializePatternFilters, withoutPatternFilter, withPatternFilter } from '../logPatternFilters';

describe('log pattern filters in the URL', () => {
  it('round-trips and drops the key when empty', () => {
    const filters = [
      { pattern: 'GET <*> 200', exclude: false },
      { pattern: 'timeout "<*>"', exclude: true },
    ];
    expect(parsePatternFilters(serializePatternFilters(filters))).toEqual(filters);
    expect(serializePatternFilters([])).toBeUndefined();
  });
  it('ignores values that do not parse', () => {
    expect(parsePatternFilters('nope')).toEqual([]);
    expect(parsePatternFilters('{"a":1}')).toEqual([]);
    expect(parsePatternFilters('[["", true],[1,false],["ok"]]')).toEqual([{ pattern: 'ok', exclude: false }]);
    expect(parsePatternFilters(null)).toEqual([]);
  });
  it('replaces a pattern filtered again and removes one', () => {
    const a = withPatternFilter([{ pattern: 'p', exclude: false }], { pattern: 'p', exclude: true });
    expect(a).toEqual([{ pattern: 'p', exclude: true }]);
    expect(withoutPatternFilter(a, 'p')).toEqual([]);
  });
});
