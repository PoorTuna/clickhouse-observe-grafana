/**
 * Firing alerts per service, loaded once per page for every badge that needs them (inventory, service
 * header, service map). Cached for a short time and shared between callers, reloaded on the APM
 * refresh nonce. Alerting unavailable or not permitted: no counts and no error (the badges just are not there).
 */
import { useEffect, useMemo, useState } from 'react';
import { listApmRules, listRuleStates } from './api';
import { firingAlertCounts } from './serviceAlerts';
import { ApmRule, ApmRuleState } from './types';

/** Callers within this window of a load share its result. */
const CACHE_MS = 15_000;
const NO_COUNTS: Map<string, number> = new Map();

interface Loaded {
  rules: ApmRule[];
  states: Map<string, ApmRuleState>;
}
let cache: { nonce: number; at: number; promise: Promise<Loaded | undefined> } | undefined;

export function useFiringAlerts(refreshNonce: number, environment: string): Map<string, number> {
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  useEffect(() => {
    let cancelled = false;
    loadShared(refreshNonce).then((l) => !cancelled && setLoaded(l));
    return () => {
      cancelled = true;
    };
  }, [refreshNonce]);
  return useMemo(
    () => (loaded ? firingAlertCounts(loaded.rules, loaded.states, environment) : NO_COUNTS),
    [loaded, environment]
  );
}

function loadShared(nonce: number): Promise<Loaded | undefined> {
  const now = Date.now();
  if (cache && cache.nonce === nonce && now - cache.at < CACHE_MS) {
    return cache.promise;
  }
  const promise = Promise.all([listApmRules(), listRuleStates()])
    .then(([rules, states]): Loaded => ({ rules, states }))
    .catch(() => undefined);
  cache = { nonce, at: now, promise };
  return promise;
}
