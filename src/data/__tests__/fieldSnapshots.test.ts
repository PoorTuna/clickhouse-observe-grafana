import { loadFieldSnapshot, saveFieldSnapshot, encodeFieldSnapshot } from '../fieldSnapshots';
import { FieldModel } from '../../sql/fieldModel';
import { jsonPathField } from '../../sql/jsonPaths';

const col = (name: string, rawType = 'String'): FieldModel => ({
  id: `col:${name}`,
  name,
  displayName: name,
  sqlExpr: name,
  type: 'string',
  source: 'column',
  rawType,
});

const wide = (n: number): FieldModel[] => [
  col('Body'),
  col('Payload', 'JSON'),
  ...Array.from({ length: n }, (_, i) =>
    jsonPathField('Payload', `attributes.group${i % 50}.key_${i}`, undefined, i % 3 === 0 ? ['Int64'] : undefined)
  ),
];

describe('field snapshots', () => {
  beforeEach(() => localStorage.clear());

  it('round-trips a wide table that the old 400k-char cap skipped', () => {
    const fields = wide(4000);
    expect(JSON.stringify(fields).length).toBeGreaterThan(400_000);
    saveFieldSnapshot('k', fields);
    expect(loadFieldSnapshot('k')).toEqual(fields);
  });

  it('is much smaller than the plain list', () => {
    const fields = wide(1000);
    expect(encodeFieldSnapshot(fields).length).toBeLessThan(JSON.stringify(fields).length / 2);
  });

  it('still loads an entry written by the older plain-array format', () => {
    const fields = wide(5);
    localStorage.setItem('poortuna-clickhouse-observe:fields:old', JSON.stringify(fields));
    expect(loadFieldSnapshot('old')).toEqual(fields);
  });

  it('is bounded: past the per-table cap nothing is stored; old tables go first over the total cap', () => {
    saveFieldSnapshot('huge', wide(20000));
    expect(loadFieldSnapshot('huge')).toBeUndefined();
    for (let i = 0; i < 6; i++) {
      saveFieldSnapshot(`t${i}`, wide(9000));
    }
    expect(loadFieldSnapshot('t5')).toBeDefined();
    expect(loadFieldSnapshot('t0')).toBeUndefined();
  });

  it('ignores garbage', () => {
    localStorage.setItem('poortuna-clickhouse-observe:fields:bad', '{"v":2,"f":[[1,2]]}');
    expect(loadFieldSnapshot('bad')).toBeUndefined();
  });
});
