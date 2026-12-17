import {
  forScope,
  mergeAnnotations,
  RawAnnotation,
  toPayload,
  toStoredAnnotations,
  canModify,
  canAnnotate,
} from './model';

const raw = (over: Partial<RawAnnotation>): RawAnnotation => ({
  id: 1,
  time: 1000,
  text: 'deploy',
  tags: ['apm', 'service.name:cart'],
  userId: 7,
  ...over,
});

describe('toPayload', () => {
  it('tags the service and environment and adds user tags once', () => {
    expect(toPayload({ time: 5, text: ' hi ', tags: ['x', ' ', 'x', 'apm'] }, 'cart', 'prod')).toEqual({
      time: 5,
      text: 'hi',
      tags: ['apm', 'service.name:cart', 'service.environment:prod', 'x'],
    });
  });
  it('sets timeEnd only for a real range', () => {
    expect(toPayload({ time: 5, end: 9, text: 'a', tags: [] }, 's', undefined)).toMatchObject({
      timeEnd: 9,
      tags: ['apm', 'service.name:s'],
    });
    expect(toPayload({ time: 5, end: 5, text: 'a', tags: [] }, 's', undefined).timeEnd).toBeUndefined();
  });
});

describe('toStoredAnnotations', () => {
  it('maps tags, range and user tags', () => {
    const [a] = toStoredAnnotations([
      raw({ timeEnd: 2000, tags: ['apm', 'service.name:cart', 'service.environment:prod', 'rollout'] }),
    ]);
    expect(a).toMatchObject({ service: 'cart', environment: 'prod', end: 2000, tags: ['rollout'] });
  });
  it('drops rows without the apm or service tag, id or time', () => {
    expect(
      toStoredAnnotations([
        raw({ tags: ['service.name:cart'] }),
        raw({ tags: ['apm'] }),
        raw({ id: undefined }),
        raw({ time: undefined }),
      ])
    ).toEqual([]);
  });
  it('treats an end not after the start as a single time', () => {
    expect(toStoredAnnotations([raw({ timeEnd: 1000 })])[0].end).toBeUndefined();
  });
});

describe('forScope', () => {
  const items = toStoredAnnotations([
    raw({ id: 1 }),
    raw({ id: 2, tags: ['apm', 'service.name:cart', 'service.environment:prod'] }),
    raw({ id: 3, tags: ['apm', 'service.name:cart', 'service.environment:dev'] }),
    raw({ id: 4, tags: ['apm', 'service.name:other'] }),
  ]);
  it('filters by service', () => {
    expect(forScope(items, 'cart', undefined).map((a) => a.id)).toEqual([1, 2, 3]);
  });
  it('filters by environment, keeping those without one', () => {
    expect(forScope(items, 'cart', 'prod').map((a) => a.id)).toEqual([1, 2]);
    expect(forScope(items, 'cart', 'ENVIRONMENT_ALL').map((a) => a.id)).toEqual([1, 2, 3]);
  });
});

describe('mergeAnnotations', () => {
  it('keeps derived markers and appends stored ones with colour, range and id', () => {
    const stored = toStoredAnnotations([raw({ timeEnd: 3000, tags: ['apm', 'service.name:cart', 'tag1'] })]);
    const merged = mergeAnnotations([{ time: 1, text: '1.0' }], stored, 'orange');
    expect(merged).toEqual([
      { time: 1, text: '1.0' },
      { time: 1000, end: 3000, text: 'deploy #tag1', color: 'orange', id: 1 },
    ]);
  });
});

describe('permissions', () => {
  const [a] = toStoredAnnotations([raw({})]);
  it('lets the author and admins modify', () => {
    expect(canModify(a, { id: 7, orgRole: 'Editor' })).toBe(true);
    expect(canModify(a, { id: 8, orgRole: 'Editor' })).toBe(false);
    expect(canModify(a, { id: 8, orgRole: 'Admin' })).toBe(true);
    expect(canModify(a, undefined)).toBe(false);
  });
  it('lets editors add, not viewers', () => {
    expect(canAnnotate('Editor')).toBe(true);
    expect(canAnnotate('Viewer')).toBe(false);
  });
});
