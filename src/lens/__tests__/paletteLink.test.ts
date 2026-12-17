import { paletteTarget, requestPicker, takePickerRequest } from '../paletteLink';

const D = 'http://g/d/abc123/my-dash?orgId=1&from=now-1y&to=now';
const params = (p: string) => Object.fromEntries(new URL(p, 'http://g').searchParams);

describe('command palette: Edit panel in Visualize (round 10 #1)', () => {
  it('opens the panel being edited, with the dashboard time', () => {
    expect(params(paletteTarget(`${D}&editPanel=4`, 36).path)).toEqual({
      dash: 'abc123', panel: '4', pi: '10', from: 'now-1y', to: 'now', dfrom: 'now-1y', dto: 'now',
    });
    expect(params(paletteTarget(`${D}&viewPanel=panel-7`).path).panel).toBe('7');
  });

  it('asks for the panel picker on the dashboard when no panel is open', () => {
    const t = paletteTarget(D);
    expect(t.picker).toBe('abc123');
    expect(params(t.path)).toEqual({ from: 'now-1y', to: 'now' });
  });

  it('elsewhere asks for the picker with no dashboard', () => {
    expect(paletteTarget('http://g/explore')).toEqual({ path: '/a/poortuna-clickhouse-observe-app/visualize', picker: '' });
  });

  it('a picker request is used once', () => {
    requestPicker('abc');
    expect(takePickerRequest()).toBe('abc');
    expect(takePickerRequest()).toBeUndefined();
  });
});
