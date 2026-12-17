/**
 * The Instance select's options (APM-MET-02): the instances seen in the range, plus every selected
 * value that was not seen (it may be an instance that ended) kept as an option flagged with a warning.
 */
import { InstanceOption } from '../contracts/metrics';
import { shortInstance } from './format';

export const NOT_SEEN_NOTE = 'not seen in this range';
const WARNING_MARK = '\u26A0';

export interface InstanceChoice {
  value: string;
  label: string;
  description: string;
}

export interface InstanceChoices {
  options: InstanceChoice[];
  /** Selected values missing from the range. */
  unseen: string[];
}

export function instanceChoices(seen: InstanceOption[], selected: string[]): InstanceChoices {
  const known = new Set(seen.map((o) => o.value));
  const unseen = selected.filter((v) => !known.has(v));
  const options = [
    ...seen.map((o) => ({
      value: o.value,
      label: shortInstance(o.value),
      description: `${o.sourceKey || 'unnamed'} \u00B7 host ${o.host || '\u2013'} \u00B7 ${o.points} points`,
    })),
    ...unseen.map((v) => ({ value: v, label: `${WARNING_MARK} ${shortInstance(v)}`, description: `${v} \u00B7 ${NOT_SEEN_NOTE}` })),
  ];
  return { options, unseen };
}
