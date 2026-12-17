import { sparkPath } from '../components/Spark';

describe('sparkPath', () => {
  it('draws both series on one scale and breaks the line at nulls', () => {
    const p = sparkPath(
      { times: [0, 10, 20], values: [0, null, 10] },
      { times: [0, 10, 20], values: [10, 10, 10] },
      100,
      20
    );
    expect(p.main).toBe('M2.0,18.0M98.0,2.0');
    expect(p.previous).toBe('M2.0,2.0L50.0,2.0L98.0,2.0');
  });
});
