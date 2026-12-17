import { ENVIRONMENT_ALL } from '../constants';
import { DEFAULT_MAX_SERVICES, effectiveEnvironment, maxServicesOf } from '../settings';

describe('APM settings (GLOBAL-14)', () => {
  it('clamps the inventory cap to 1..5000 and defaults to 1000', () => {
    expect(maxServicesOf({})).toBe(DEFAULT_MAX_SERVICES);
    expect(maxServicesOf({ maxServices: 20 })).toBe(20);
    expect(maxServicesOf({ maxServices: 99999 })).toBe(5000);
    expect(maxServicesOf({ maxServices: 0 })).toBe(DEFAULT_MAX_SERVICES);
    expect(maxServicesOf({ maxServices: Number.NaN })).toBe(DEFAULT_MAX_SERVICES);
  });

  it('uses the URL environment, then the default, then all', () => {
    expect(effectiveEnvironment('prod', { defaultEnvironment: 'dev' }, ENVIRONMENT_ALL)).toBe('prod');
    expect(effectiveEnvironment(null, { defaultEnvironment: ' dev ' }, ENVIRONMENT_ALL)).toBe('dev');
    expect(effectiveEnvironment(undefined, {}, ENVIRONMENT_ALL)).toBe(ENVIRONMENT_ALL);
    expect(effectiveEnvironment(ENVIRONMENT_ALL, { defaultEnvironment: 'dev' }, ENVIRONMENT_ALL)).toBe(ENVIRONMENT_ALL);
  });
});
