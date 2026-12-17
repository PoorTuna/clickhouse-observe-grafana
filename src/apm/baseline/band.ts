/** The optional "expected range" on the overview charts: baseline median +/- BAND_SIGMAS sigma, drawn as flat dashed lines. */
import { ApmSeries } from '../components/ApmChart';
import { BAND_SIGMAS, BaselineMetric, expectedBand, ServiceHealth } from './model';

export const BAND_LABEL = 'Expected range (baseline)';

/** Low and high lines across `times`; none when the service has no usable baseline. */
export function bandSeries(
  health: ServiceHealth | undefined,
  metric: BaselineMetric,
  times: number[],
  color: string
): ApmSeries[] {
  if (!health || health.insufficient || times.length === 0) {
    return [];
  }
  const band = expectedBand(metric, health.samples[metric]);
  const line = (name: string, value: number): ApmSeries => ({
    name,
    color,
    dashed: true,
    points: times.map((time) => ({ time, value })),
  });
  return [line(`${BAND_LABEL} high (+${BAND_SIGMAS} sigma)`, band.high), line(`${BAND_LABEL} low`, band.low)];
}
