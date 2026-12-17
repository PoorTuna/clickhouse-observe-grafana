import { listableFields } from '../FieldSidebar';
import { FieldModel } from '../../../sql/fieldModel';

const col = (name: string, type: FieldModel['type']): FieldModel => ({ id: `col:${name}`, name, displayName: name, sqlExpr: name, type, source: 'column' });
const key = (m: string, k: string): FieldModel => ({ id: `map:${m}:${k}`, name: k, displayName: `${m}.${k}`, sqlExpr: `${m}['${k}']`, type: 'string', source: 'map', mapColumn: m });

it('lists Map keys where their column is, like JSON paths; a Map without keys stays a row (round 10 #4)', () => {
  const fields = [col('A', 'string'), col('Attrs', 'map'), col('Empty', 'map'), col('Z', 'string'), key('Attrs', 'b'), key('Attrs', 'a')];
  expect(listableFields(fields).map((f) => f.displayName)).toEqual(['A', 'Attrs.a', 'Attrs.b', 'Empty', 'Z']);
  // A Map shown as a grid column stays a row, so it can be removed here.
  expect(listableFields(fields, new Set(['col:Attrs'])).map((f) => f.displayName)).toContain('Attrs');
});
