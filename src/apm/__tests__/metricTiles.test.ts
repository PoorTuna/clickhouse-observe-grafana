import { lastValue } from '../components/MetricTiles';
import { formatTile } from '../metrics/format';
import { GO_PANELS, GO_TILES, isEstimated, resolvePanels } from '../metrics/panels';

describe('stat tiles and the estimated marker', () => {
  it('marks only panels with a histogram percentile as estimated', () => {
    expect(GO_TILES.map((t) => t.id)).toEqual(['GT1', 'GT2', 'GT3']);
    expect(GO_TILES.filter(isEstimated).map((t) => t.id)).toEqual(['GT3']);
    expect(GO_PANELS.some(isEstimated)).toBe(false);
  });

  it('draws a tile only when its metric is emitted', () => {
    const { drawn } = resolvePanels(GO_TILES, new Set(['go.goroutine.count']));
    expect(drawn.map((t) => t.id)).toEqual(['GT1']);
  });

  it('takes the newest value, summed over series at that time', () => {
    expect(lastValue([])).toBeNull();
    expect(
      lastValue([
        { key: 'a', points: [{ time: 1, value: 5 }, { time: 2, value: 3 }] },
        { key: 'b', points: [{ time: 2, value: 4 }, { time: 3, value: null }] },
      ])
    ).toBe(7);
  });

  it('formats a seconds tile as a duration', () => {
    expect(formatTile(0.0042, 'seconds')).toBe('4.2 ms');
    expect(formatTile(null, 'seconds')).toBe('–');
  });
});
