/** Service colours of the waterfall: one theme colour per service, by first appearance. */
import { GrafanaTheme2 } from '@grafana/data';

/** Named colours of the Grafana palette; red is kept for failures and error marks. */
const SERVICE_COLOR_NAMES = ['blue', 'orange', 'green', 'purple', 'yellow', 'super-light-blue', 'dark-green', 'light-purple', 'dark-orange', 'semi-dark-blue'];

export function serviceColors(theme: GrafanaTheme2, services: string[]): Map<string, string> {
  return new Map(services.map((s, i) => [s, theme.visualization.getColorByName(SERVICE_COLOR_NAMES[i % SERVICE_COLOR_NAMES.length])]));
}

/** Critical path segments and the failure badge (Kibana #BC1E70 / #C61E25). */
export const CRITICAL_PATH_COLOR = '#BC1E70';
export const ERROR_MARK_COLOR = '#C61E25';
