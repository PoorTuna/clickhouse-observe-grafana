import { buildFilterConditions } from '../queryBuilder';
import { buildFieldIndex } from '../fields';
import { FieldModel, integerSpec, isIntegerLiteral, integerValueError } from '../fieldModel';
import { kqlToSql, parseKql } from '../kql';
import { validateConditionValue } from '../../components/AddFilter/FilterEditForm';
import type { FilterPill, SourceConfig } from '../../types';

const config = { columns: { timestamp: 'Timestamp', body: 'Body' }, database: 'd', logsTable: 't' } as unknown as SourceConfig;
const col = (name: string, rawType: string): FieldModel => ({
  id: `col:${name}`,
  name,
  displayName: name,
  sqlExpr: name,
  type: 'number',
  source: 'column',
  rawType,
});
const index = buildFieldIndex([
  col('Status', 'Int32'),
  col('Count', 'Nullable(UInt16)'),
  col('Lc', 'LowCardinality(Nullable(Int8))'),
  col('Ratio', 'Float64'),
]);
const pill = (p: Partial<FilterPill>): FilterPill => ({ id: 'x', field: 'Status', op: '=', value: '', ...p });
const sql = (p: Partial<FilterPill>) => buildFilterConditions([pill(p)], config, index)[0];

describe('integerSpec', () => {
  it('unwraps Nullable / LowCardinality', () => {
    expect(integerSpec('Int32')).toEqual({ unsigned: false, bits: 32 });
    expect(integerSpec('Nullable(UInt16)')).toEqual({ unsigned: true, bits: 16 });
    expect(integerSpec('LowCardinality(Nullable(Int8))')).toEqual({ unsigned: false, bits: 8 });
    expect(integerSpec('Float64')).toBeUndefined();
    expect(integerSpec('String')).toBeUndefined();
  });
  it('checks literals against range and sign', () => {
    const u8 = integerSpec('UInt8')!;
    expect(isIntegerLiteral('255', u8)).toBe(true);
    expect(isIntegerLiteral('256', u8)).toBe(false);
    expect(isIntegerLiteral('-1', u8)).toBe(false);
    expect(isIntegerLiteral('1.5', integerSpec('Int64')!)).toBe(false);
    expect(integerValueError('-1', u8)).toMatch(/unsigned/);
    expect(integerValueError('1.5', u8)).toMatch(/whole number/);
  });
});

describe('integer field compile guard', () => {
  it('keeps whole numbers as before', () => {
    expect(sql({ value: '5' })).toBe("\"Status\" = '5'");
    expect(sql({ op: 'one_of', values: ['1', '2'] })).toBe("\"Status\" IN ('1', '2')");
  });
  it('never compares a float string to an integer column', () => {
    expect(sql({ value: '1.5' })).toBe("toFloat64(\"Status\") IN (1.5)");
    expect(sql({ op: '!=', value: '1.5' })).toBe("NOT (toFloat64(\"Status\") IN (1.5))");
    expect(sql({ value: 'abc' })).toBe('0');
    expect(sql({ field: 'Count', value: '-1' })).toBe("toFloat64(\"Count\") IN (-1)");
    expect(sql({ field: 'Lc', value: '300' })).toBe("toFloat64(\"Lc\") IN (300)");
  });
  it('splits mixed lists', () => {
    expect(sql({ op: 'one_of', values: ['1', '2.5', 'x'] })).toBe("(\"Status\" IN ('1') OR toFloat64(\"Status\") IN (2.5))");
    expect(sql({ op: 'not_one_of', values: ['x'] })).toBe('NOT (0)');
  });
  it('ranges with decimals compare as Float64; dates are rejected', () => {
    expect(sql({ op: 'gte', value: '2' })).toBe("\"Status\" >= '2'");
    expect(sql({ op: 'gte', value: '2.5' })).toBe("toFloat64(\"Status\") >= '2.5'");
    expect(sql({ op: 'between', value: '', values: ['1', '2.5'] })).toBe("toFloat64(\"Status\") BETWEEN '1' AND '2.5'");
    expect(sql({ op: 'gte', value: '2026-01-01' })).toBe('1=0');
  });
  it('leaves float columns alone', () => {
    expect(sql({ field: 'Ratio', value: '1.5' })).toBe("\"Ratio\" = '1.5'");
  });
  it('guards KQL equality too', () => {
    expect(kqlToSql(parseKql('Status:1.5'), config, index)).toBe("toFloat64(\"Status\") IN (1.5)");
    expect(kqlToSql(parseKql('Status:5'), config, index)).toBe("\"Status\" = '5'");
  });
});

describe('validateConditionValue', () => {
  const int = { type: 'number' as const, source: 'column' as const, rawType: 'Nullable(UInt32)' };
  const flt = { type: 'number' as const, source: 'column' as const, rawType: 'Float64' };
  const none: [string, string] = ['', ''];
  it('rejects non-integers for is / one of / ranges', () => {
    expect(validateConditionValue(int, '=', '1.5', [], none)).toMatch(/whole number/);
    expect(validateConditionValue(int, '!=', '-3', [], none)).toMatch(/unsigned/);
    expect(validateConditionValue(int, 'one_of', '', ['1', '2.5'], none)).toMatch(/2.5/);
    expect(validateConditionValue(int, 'gte', '1.5', [], none)).toMatch(/whole number/);
    expect(validateConditionValue(int, 'between', '', [], ['1', '2.5'])).toMatch(/whole number/);
  });
  it('accepts integers, empty drafts and float fields', () => {
    expect(validateConditionValue(int, '=', '15', [], none)).toBeNull();
    expect(validateConditionValue(int, '=', '', [], none)).toBeNull();
    expect(validateConditionValue(flt, '=', '1.5', [], none)).toBeNull();
    expect(validateConditionValue(undefined, '=', '1.5', [], none)).toBeNull();
  });
});
