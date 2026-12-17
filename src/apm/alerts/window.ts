import { WINDOW_UNITS } from './constants';
import { RuleParams } from './types';

/** The rule's window in seconds. */
export function windowSeconds(p: Pick<RuleParams, 'windowSize' | 'windowUnit'>): number {
  return Math.max(1, Math.round(p.windowSize * WINDOW_UNITS[p.windowUnit]));
}
