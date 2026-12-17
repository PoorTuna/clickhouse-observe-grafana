/**
 * Firing alerts per service (the badges of the inventory, service header and service map), from the
 * APM rules and the evaluation state Grafana reports for them. Pure: the hook loads, this maps.
 */
import { ENVIRONMENT_ALL } from '../constants';
import { ServiceGraph } from '../serviceMap/graph';
import { ApmRule, ApmRuleState } from './types';

/** Instance states that count as firing (the prometheus-compatible endpoint spells it Alerting). */
const FIRING_STATES = ['firing', 'alerting'];

/**
 * Firing alert instances by service name. A rule counts when its environment is the selected one,
 * or either side is "all environments" (same matching as the service Alerts tab). Paused rules do not count.
 */
export function firingAlertCounts(
  rules: ApmRule[],
  states: Map<string, ApmRuleState>,
  environment: string = ENVIRONMENT_ALL
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const rule of rules) {
    if (rule.paused || !matchesEnvironment(rule, environment)) {
      continue;
    }
    const firing = (states.get(rule.uid)?.alerts ?? []).filter((a) => FIRING_STATES.includes(a.state)).length;
    if (firing > 0) {
      counts.set(rule.params.service, (counts.get(rule.params.service) ?? 0) + firing);
    }
  }
  return counts;
}

function matchesEnvironment(rule: ApmRule, environment: string): boolean {
  return (
    environment === ENVIRONMENT_ALL ||
    rule.params.environment === ENVIRONMENT_ALL ||
    rule.params.environment === environment
  );
}

/** The map reduced to the services that have firing alerts and the connections between them. */
export function onlyAlerting(graph: ServiceGraph, counts: ReadonlyMap<string, number>): ServiceGraph {
  const nodes = graph.nodes.filter((n) => n.kind === 'service' && (counts.get(n.name) ?? 0) > 0);
  const ids = new Set(nodes.map((n) => n.id));
  return { nodes, edges: graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) };
}
