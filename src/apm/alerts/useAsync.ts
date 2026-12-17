import { useEffect, useState } from 'react';

/** Runs `load` on mount and whenever `deps` change; failures leave `data` undefined. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]): { data: T | undefined } {
  const [data, setData] = useState<T>();
  useEffect(() => {
    let cancelled = false;
    load()
      .then((d) => !cancelled && setData(d))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data };
}
