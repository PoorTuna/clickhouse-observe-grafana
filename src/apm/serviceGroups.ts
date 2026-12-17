/**
 * Service groups (Kibana "Service groups", APM-GLOBAL-10..12): a saved KQL query over the span
 * attributes that selects services. A group scopes the inventory and the service map by adding its
 * query to the page's conditions. Groups are stored in the APM settings (jsonData.apm.serviceGroups).
 */
import { buildSearchClause } from '../sql/queryBuilder';
import { FieldIndex } from '../sql/fields';
import { SourceConfig } from '../types';

export interface ServiceGroup {
  id: string;
  name: string;
  description?: string;
  /** Hex colour of the card's avatar. */
  color: string;
  /** KQL over the span columns and resource attributes, e.g. `ServiceName:checkout or ResourceAttributes.service.namespace:shop`. */
  query: string;
  /** ISO time of creation, for the "Recently added" sort. */
  createdAt?: string;
}

export const GROUP_COLORS = ['#6092C0', '#D36086', '#9170B8', '#CA8EAE', '#D6BF57', '#B9A888', '#DA8B45', '#AA6556', '#54B399', '#E7664C'];
export const DEFAULT_GROUP_COLOR = GROUP_COLORS[0];
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export type GroupSort = 'recent' | 'alphabetical';

/** The SQL condition a group adds to a page's WHERE, parenthesised so an `or` never leaks out; throws on invalid KQL. */
export function groupCondition(group: Pick<ServiceGroup, 'query'>, config: SourceConfig, index?: FieldIndex): string {
  return `(${buildSearchClause(group.query, config, index)})`;
}

/** The parse error of a group query, null when it compiles and is not empty. */
export function groupQueryError(query: string, config: SourceConfig, index?: FieldIndex): string | null {
  if (!query.trim()) {
    return 'Enter a query to select services';
  }
  try {
    buildSearchClause(query, config, index);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Why a group cannot be saved, null when valid. */
export function groupError(group: Pick<ServiceGroup, 'name' | 'color'>): string | null {
  if (!group.name.trim()) {
    return 'Please provide a valid name value';
  }
  return HEX_COLOR.test(group.color) ? null : 'Color must be a hex value like #6092C0';
}

/** Groups matching the card filter (name or description), in the chosen order. */
export function visibleGroups(groups: ServiceGroup[], filter: string, sort: GroupSort): ServiceGroup[] {
  const needle = filter.trim().toLowerCase();
  const matching = groups.filter((g) => !needle || `${g.name} ${g.description ?? ''}`.toLowerCase().includes(needle));
  return [...matching].sort((a, b) =>
    sort === 'alphabetical' ? a.name.localeCompare(b.name) : (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
  );
}

/** Services of the inventory that a group selects: the names in `members`, the rows' order kept. */
export function groupMembers<T extends { service: string }>(rows: T[], members: ReadonlySet<string>): T[] {
  return rows.filter((r) => members.has(r.service));
}

export function groupById(groups: ServiceGroup[] | undefined, id: string | undefined): ServiceGroup | undefined {
  return id ? groups?.find((g) => g.id === id) : undefined;
}

/** A group id for a new group. */
export function newGroupId(now: number = Date.now()): string {
  return `sg_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** The first letter of the name for the card avatar. */
export function groupInitial(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}
