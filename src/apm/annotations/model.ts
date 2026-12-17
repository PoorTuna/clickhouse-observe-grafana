/** Stored annotations (APM-ANN-02): Grafana annotations tagged for a service, merged with the derived version markers. */
import { ApmAnnotation } from '../components/ApmChart';
import { ENVIRONMENT_ALL, ENVIRONMENT_NOT_DEFINED } from '../constants';

export const ANNOTATION_TAG = 'apm';
export const SERVICE_TAG_PREFIX = 'service.name:';
export const ENVIRONMENT_TAG_PREFIX = 'service.environment:';
/** Stored markers are orange, the derived version markers stay green. */
export const STORED_ANNOTATION_COLOR = 'orange';

/** One annotation as Grafana's API returns it (the fields used here). */
export interface RawAnnotation {
  id?: number;
  time?: number;
  timeEnd?: number;
  text?: string;
  tags?: string[];
  userId?: number;
  login?: string;
}

export interface StoredAnnotation {
  id: number;
  time: number;
  /** Set for a range; absent for a single time. */
  end?: number;
  text: string;
  /** User tags only (the apm / service / environment tags are implied). */
  tags: string[];
  service: string;
  environment?: string;
  userId?: number;
  login?: string;
}

export interface AnnotationDraft {
  time: number;
  end?: number;
  text: string;
  tags: string[];
}

/** The body for POST / PUT /api/annotations. */
export interface AnnotationPayload {
  time: number;
  timeEnd?: number;
  text: string;
  tags: string[];
}

export function toPayload(draft: AnnotationDraft, service: string, environment: string | undefined): AnnotationPayload {
  const tags = [ANNOTATION_TAG, `${SERVICE_TAG_PREFIX}${service}`];
  if (environment) {
    tags.push(`${ENVIRONMENT_TAG_PREFIX}${environment}`);
  }
  const extra = draft.tags.map((t) => t.trim()).filter((t) => t && !tags.includes(t));
  const payload: AnnotationPayload = {
    time: draft.time,
    text: draft.text.trim(),
    tags: [...tags, ...Array.from(new Set(extra))],
  };
  if (draft.end !== undefined && draft.end > draft.time) {
    payload.timeEnd = draft.end;
  }
  return payload;
}

/** Maps Grafana's rows; rows without the apm tag, a service tag, an id or a time are dropped. */
export function toStoredAnnotations(rows: RawAnnotation[]): StoredAnnotation[] {
  return rows.flatMap((r) => {
    const tags = r.tags ?? [];
    const service = tagValue(tags, SERVICE_TAG_PREFIX);
    if (!tags.includes(ANNOTATION_TAG) || service === undefined || r.id === undefined || r.time === undefined) {
      return [];
    }
    const end = r.timeEnd !== undefined && r.timeEnd > r.time ? r.timeEnd : undefined;
    return [
      {
        id: r.id,
        time: r.time,
        end,
        text: r.text ?? '',
        tags: tags.filter(
          (t) => t !== ANNOTATION_TAG && !t.startsWith(SERVICE_TAG_PREFIX) && !t.startsWith(ENVIRONMENT_TAG_PREFIX)
        ),
        service,
        environment: tagValue(tags, ENVIRONMENT_TAG_PREFIX),
        userId: r.userId,
        login: r.login,
      },
    ];
  });
}

/**
 * The annotations for a service. An annotation stored with an environment shows only when that environment is
 * selected (or none is); one without an environment shows everywhere.
 */
export function forScope(
  items: StoredAnnotation[],
  service: string,
  environment: string | undefined
): StoredAnnotation[] {
  const env =
    environment && environment !== ENVIRONMENT_ALL && environment !== ENVIRONMENT_NOT_DEFINED ? environment : undefined;
  return items.filter((a) => a.service === service && (!env || !a.environment || a.environment === env));
}

/** Derived markers first, then the stored ones (distinct colour, range when set, id for edit / delete). */
export function mergeAnnotations(derived: ApmAnnotation[], stored: StoredAnnotation[], color: string): ApmAnnotation[] {
  return [
    ...derived,
    ...stored.map((a) => ({
      time: a.time,
      end: a.end,
      text: [a.text, ...a.tags.map((t) => `#${t}`)].filter(Boolean).join(' '),
      color,
      id: a.id,
    })),
  ];
}

/** Editing needs to be the author (Grafana lets Admins change any annotation). */
export function canModify(a: StoredAnnotation, user: { id?: number; orgRole?: string } | undefined): boolean {
  return user !== undefined && (user.orgRole === 'Admin' || (user.id !== undefined && a.userId === user.id));
}

/** Adding needs Editor or above. */
export function canAnnotate(orgRole: string | undefined): boolean {
  return orgRole === 'Editor' || orgRole === 'Admin';
}

function tagValue(tags: string[], prefix: string): string | undefined {
  const t = tags.find((x) => x.startsWith(prefix));
  return t === undefined ? undefined : t.slice(prefix.length);
}
