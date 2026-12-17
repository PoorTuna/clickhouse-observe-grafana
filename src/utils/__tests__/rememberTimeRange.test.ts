import { rememberTimeRange, resolveDefaultTimeRange } from '../defaultTimeRange';

describe('time range shared across pages', () => {
  beforeEach(() => sessionStorage.clear());

  it('opens on the admin default when nothing was used yet', () => {
    expect(resolveDefaultTimeRange({ from: 'now-6h', to: 'now' }).raw).toEqual({ from: 'now-6h', to: 'now' });
  });

  it('opens on the range last used on another page (APM -> Discover)', () => {
    rememberTimeRange('now-24h', 'now');
    expect(resolveDefaultTimeRange({ from: 'now-6h', to: 'now' }).raw).toEqual({ from: 'now-24h', to: 'now' });
  });

  it('keeps absolute ranges (epoch ms in the URL)', () => {
    rememberTimeRange('1797464000000', '1797467600000');
    const r = resolveDefaultTimeRange();
    expect(r.from.valueOf()).toBe(1797464000000);
    expect(r.to.valueOf()).toBe(1797467600000);
  });

  it('ignores missing or invalid bounds', () => {
    rememberTimeRange('now-24h', null);
    rememberTimeRange('garbage', 'now');
    expect(resolveDefaultTimeRange({ from: 'now-6h', to: 'now' }).raw).toEqual({ from: 'now-6h', to: 'now' });
  });
});
