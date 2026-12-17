/**
 * The rule's KQL filter, compiled with the same compiler as the APM search bar (Discover's KQL on
 * the raw span columns). The SQL condition is stored with the rule: Grafana evaluates it without
 * the page's field index.
 */
import { FieldIndex } from '../../sql/fields';
import { buildSearchClause } from '../../sql/queryBuilder';
import { SourceConfig } from '../../types';

export interface KqlCompiled {
  /** SQL condition on the raw spans; '' when there is no filter or it does not parse. */
  condition: string;
  error: string;
}

export function compileKql(kql: string, config: SourceConfig, index: FieldIndex): KqlCompiled {
  if (!kql.trim()) {
    return { condition: '', error: '' };
  }
  try {
    return { condition: buildSearchClause(kql, config, index), error: '' };
  } catch (e) {
    return { condition: '', error: e instanceof Error ? e.message : String(e) };
  }
}
