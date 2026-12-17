import { renderHook, waitFor } from '@testing-library/react';
import { dateTime } from '@grafana/data';
import { ContractQuery, useContract } from '../contracts/useContract';

jest.mock('../../data/runQuery', () => ({
  // Never resolves: the request is still in flight when the query goes away.
  runQueryRows: jest.fn(() => new Promise(() => undefined)),
}));

const RANGE = { from: dateTime(0), to: dateTime(1000), raw: { from: 'now-1h', to: 'now' } };
const QUERY: ContractQuery<number> = { id: 'T', source: 'raw', sql: 'SELECT 1', map: () => 1 };

describe('useContract', () => {
  it('stops loading when the query goes away while a request is in flight', async () => {
    const { result, rerender } = renderHook(({ q }) => useContract<number>(q, 'ds', RANGE), {
      initialProps: { q: QUERY as ContractQuery<number> | null },
    });
    await waitFor(() => expect(result.current.loading).toBe(true));
    rerender({ q: null });
    await waitFor(() => expect(result.current.loading).toBe(false));
  });
});
