import { metadataBadges, metadataMap, serviceMetadataQuery } from '../contracts/serviceMetadata';

describe('serviceMetadataQuery (DC-OVR-09)', () => {
  const sql = serviceMetadataQuery({ database: 'otel', tracesTable: 'otel_traces', service: 'checkout' }).sql;

  it('is scoped to the service and probes short windows only', () => {
    expect(sql).toContain("ServiceName = 'checkout'");
    expect(sql).toContain('INTERVAL 5 MINUTE');
    expect(sql).toContain('greatest($__fromTime, $__toTime - INTERVAL 5 MINUTE)');
    expect(sql).toContain('least($__toTime, $__fromTime + INTERVAL 5 MINUTE)');
  });

  it('reads the resource attributes with a bounded distinct list', () => {
    expect(sql).toContain("groupUniqArrayIf(5)(ResourceAttributes['telemetry.sdk.language']");
    expect(sql).toContain("uniqIf(ResourceAttributes['k8s.pod.name']");
    expect(sql).toContain("ResourceAttributes['service.instance.id']");
  });
});

describe('metadataMap / metadataBadges', () => {
  const full = metadataMap([
    {
      language: ['java'],
      language_n: 1,
      runtimeName: ['OpenJDK'],
      runtimeName_n: 1,
      runtimeVersion: ['21'],
      runtimeVersion_n: 1,
      serviceVersion: ['1.0', '2.0'],
      serviceVersion_n: 2,
      sdkName: ['opentelemetry'],
      sdkName_n: 1,
      sdkVersion: ['1.38'],
      sdkVersion_n: 1,
      pod: ['a', 'b', 'c', 'd', 'e'],
      pod_n: 8,
      namespace: ['shop'],
      namespace_n: 1,
      instance: ['i1', 'i2'],
      instance_n: 2,
    },
  ]);

  it('maps missing columns to empty values', () => {
    expect(full.host).toEqual({ values: [], count: 0 });
    expect(metadataMap([]).language.count).toBe(0);
  });

  it('shows only the badges with data, with their rows', () => {
    const badges = metadataBadges(full);
    expect(badges.map((b) => b.kind)).toEqual(['language', 'sdk', 'container', 'instances']);
    expect(badges[0].rows).toEqual([
      { label: 'Language', value: 'java' },
      { label: 'Runtime', value: 'OpenJDK 21' },
      { label: 'Service version', value: '1.0, 2.0' },
    ]);
    expect(badges[2].label).toBe('Kubernetes');
    expect(badges[2].rows).toContainEqual({ label: 'Pods', value: '8' });
  });

  it('no data, no badges', () => {
    expect(metadataBadges(metadataMap([]))).toEqual([]);
  });
});
