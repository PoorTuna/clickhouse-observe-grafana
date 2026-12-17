/**
 * Group-by and tag helpers of a rule, shared by the rule model and the executors. Rules saved before
 * these fields existed have none: they group by everything their type offers, like Kibana's default.
 */
import { BASELINE_GROUP_BY_OPTIONS, ERROR_COUNT_GROUP_BY_OPTIONS, GROUP_BY_OPTIONS } from './constants';
import { AlertKind, GroupByField, RuleParams } from './types';

/** The fields a rule type can be grouped by. */
export function groupByOptions(kind: AlertKind): readonly GroupByField[] {
  if (kind === 'baseline') {
    return BASELINE_GROUP_BY_OPTIONS;
  }
  return kind === 'errorCount' ? ERROR_COUNT_GROUP_BY_OPTIONS : GROUP_BY_OPTIONS;
}

/** The rule's group-by fields, in option order, limited to what its type offers. */
export function effectiveGroupBy(p: Pick<RuleParams, 'kind' | 'groupBy'>): GroupByField[] {
  const allowed = groupByOptions(p.kind);
  return allowed.filter((f) => (p.groupBy ?? allowed).includes(f));
}

/** Kibana's default tags. */
export function defaultTags(service: string): string[] {
  return ['apm', `service.name:${service}`];
}

/** Tags as stored in the `apm_tags` label (comma separated, trimmed, no empties). */
export function tagsLabel(tags: string[] | undefined): string {
  return (tags ?? [])
    .map((t) => t.trim())
    .filter(Boolean)
    .join(',');
}
