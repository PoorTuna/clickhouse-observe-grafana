import { serviceResourcesQuery, toResources } from '../contracts/mapResources';

const scope = { database: 'otel', service: 'cart', conditions: [], instances: [], bucketSeconds: 60, split: false };

describe('serviceResourcesQuery', () => {
  it('reads only the latest minutes of the service, skipping derived rows', () => {
    const sql = serviceResourcesQuery(scope).sql;
    expect(sql).toContain("ServiceName = 'cart'");
    expect(sql).toContain('$__toTime - INTERVAL 5 MINUTE');
    expect(sql).toContain("'process.cpu.time'");
    expect(sql).toContain("'process.memory.usage'");
    expect(sql).toContain('ScopeName !=');
  });
});

describe('toResources', () => {
  it('maps the cpu and memory rows and names the memory source', () => {
    const r = toResources([
      { kind: 'cpu', src: 'process.cpu.time', value: 0.25 },
      { kind: 'memory', src: 'process.memory.usage', value: '1048576' },
    ]);
    expect(r).toEqual({ cpuCores: 0.25, memoryBytes: 1048576, memorySource: 'RSS' });
  });
  it('gives nulls when the service reports neither', () => {
    expect(toResources([])).toEqual({ cpuCores: null, memoryBytes: null, memorySource: '' });
    expect(toResources([{ kind: 'cpu', src: 'x', value: null }]).cpuCores).toBeNull();
  });
});
