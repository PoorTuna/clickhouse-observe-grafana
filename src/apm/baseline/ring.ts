import { BASELINE_RING_FROM_SCORE, levelInfo, ServiceHealth } from './model';

/** Ring colour of a service on the map: its severity colour from warning up; undefined (no ring) below or without history. */
export function baselineRing(health: ServiceHealth | undefined): string | undefined {
  if (!health || health.insufficient || !health.level || health.score < BASELINE_RING_FROM_SCORE) {
    return undefined;
  }
  return levelInfo(health.level).color;
}
