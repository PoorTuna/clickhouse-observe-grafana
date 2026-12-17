import { distinctTickLabels } from '../render/XyChart';
import { formatValue, ValueFormat } from '../metricOptions';

const fmt = (f: ValueFormat) => (extra: number) => (v: number) =>
  formatValue(v, f.decimals === undefined || extra === 0 ? f : { ...f, decimals: f.decimals + extra }, String);

describe('distinctTickLabels', () => {
  it('keeps labels that already differ', () => {
    expect(distinctTickLabels([0, 0.5, 1], fmt({ id: 'percent', decimals: 1 }))).toEqual(['0.0%', '50.0%', '100.0%']);
  });

  it('adds decimals when a narrow range rounds to the same label', () => {
    expect(distinctTickLabels([0.001, 0.0012, 0.0014], fmt({ id: 'percent', decimals: 1 }))).toEqual(['0.10%', '0.12%', '0.14%']);
  });

  it('keeps every 2nd tick when whole-number labels repeat, so labels sit at their values', () => {
    expect(distinctTickLabels([0, 0.5, 1, 1.5, 2], fmt({ id: 'custom', pattern: '0,0' }))).toEqual(['0', null, '1', null, '2']);
  });
});
