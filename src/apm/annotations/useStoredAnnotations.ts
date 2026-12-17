/** The service's stored annotations in the current range, scoped to the selected environment. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { config } from '@grafana/runtime';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { listAnnotations } from './api';
import { forScope, StoredAnnotation } from './model';

export function useStoredAnnotations(service: string): {
  items: StoredAnnotation[];
  environment: string | undefined;
  reload: () => void;
} {
  const { search, refreshNonce } = useApm();
  const [all, setAll] = useState<StoredAnnotation[]>([]);
  const [nonce, setNonce] = useState(0);
  const from = search.timeRange.from.valueOf();
  const to = search.timeRange.to.valueOf();
  const environment = search.get(APM_URL.environment) || undefined;

  useEffect(() => {
    let live = true;
    listAnnotations(service, from, to).then((rows) => live && setAll(rows));
    return () => {
      live = false;
    };
  }, [service, from, to, refreshNonce, nonce]);

  const items = useMemo(() => forScope(all, service, environment), [all, service, environment]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { items, environment, reload };
}

export function currentUser(): { id?: number; orgRole?: string } | undefined {
  return config.bootData?.user as { id?: number; orgRole?: string } | undefined;
}
