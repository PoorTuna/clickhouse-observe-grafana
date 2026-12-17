import { instanceChoices, NOT_SEEN_NOTE } from '../metrics/instanceChoices';

const seen = [{ value: 'abcdefghijklmnop', sourceKey: 'service.instance.id', points: 5, lastSeen: 0, host: 'h1' }];

describe('instanceChoices', () => {
  it('lists seen instances without warnings', () => {
    const r = instanceChoices(seen, ['abcdefghijklmnop']);
    expect(r.unseen).toEqual([]);
    expect(r.options).toHaveLength(1);
    expect(r.options[0].label).toBe('abcdefgh...');
  });

  it('keeps an unknown selection as a flagged option', () => {
    const r = instanceChoices(seen, ['gone-1']);
    expect(r.unseen).toEqual(['gone-1']);
    expect(r.options[1].value).toBe('gone-1');
    expect(r.options[1].label).toContain('⚠');
    expect(r.options[1].description).toContain(NOT_SEEN_NOTE);
  });
});
