import { labelPosition } from '../components/waterfall/WaterfallRowView';

describe('waterfall row label placement', () => {
  it('goes right of a bar that ends early', () => {
    expect(labelPosition(0, 50, 100)).toEqual({ inside: false, style: { left: '50%', paddingLeft: 6 } });
  });

  it('goes left of a bar that ends late but starts with room before it', () => {
    expect(labelPosition(40, 55, 100)).toEqual({ inside: false, style: { right: '60%', paddingRight: 6 } });
  });

  it('sits inside a long bar that starts near the left edge (it ran over the name column)', () => {
    const p = labelPosition(1, 98, 100);
    expect(p.inside).toBe(true);
    expect(parseFloat(String(p.style.right))).toBeCloseTo(1);
  });
});
