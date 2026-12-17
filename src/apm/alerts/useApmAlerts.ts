/**
 * Loads the APM rules and their evaluation state, and refreshes them while the page is open
 * (a rule evaluates at most once a minute; 15 s keeps a fresh rule's first result quick to show).
 */
import { useCallback, useEffect, useState } from 'react';
import { errMsg } from '../../errMsg';
import { listApmRules, listRuleStates } from './api';
import { ApmRule, ApmRuleState } from './types';

const POLL_MS = 15_000;

export interface ApmAlertsState {
  rules: ApmRule[];
  states: Map<string, ApmRuleState>;
  loading: boolean;
  error: string | undefined;
  reload: () => void;
}

export function useApmAlerts(refreshNonce = 0): ApmAlertsState {
  const [state, setState] = useState<Omit<ApmAlertsState, 'reload'>>({ rules: [], states: new Map(), loading: true, error: undefined });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      Promise.all([listApmRules(), listRuleStates()])
        .then(([rules, states]) => !cancelled && setState({ rules, states, loading: false, error: undefined }))
        .catch((e) => !cancelled && setState((s) => ({ ...s, loading: false, error: errMsg(e) })));
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tick, refreshNonce]);

  return { ...state, reload };
}
