/** Grafana's annotations API for the APM stored annotations (decision P7: not in ClickHouse). */
import { getBackendSrv } from '@grafana/runtime';
import {
  ANNOTATION_TAG,
  AnnotationPayload,
  RawAnnotation,
  SERVICE_TAG_PREFIX,
  StoredAnnotation,
  toStoredAnnotations,
} from './model';

const ANNOTATIONS_URL = '/api/annotations';
const QUIET = { showErrorAlert: false };
const LIST_LIMIT = 500;

/** The service's annotations overlapping the range; an error is no annotations. */
export async function listAnnotations(service: string, from: number, to: number): Promise<StoredAnnotation[]> {
  try {
    const rows = await getBackendSrv().get<RawAnnotation[]>(
      ANNOTATIONS_URL,
      { tags: [ANNOTATION_TAG, `${SERVICE_TAG_PREFIX}${service}`], matchAny: false, from, to, limit: LIST_LIMIT },
      undefined,
      QUIET
    );
    return toStoredAnnotations(Array.isArray(rows) ? rows : []);
  } catch {
    return [];
  }
}

export async function createAnnotation(payload: AnnotationPayload): Promise<void> {
  await getBackendSrv().post(ANNOTATIONS_URL, payload, QUIET);
}

export async function updateAnnotation(id: number, payload: AnnotationPayload): Promise<void> {
  await getBackendSrv().put(`${ANNOTATIONS_URL}/${id}`, payload, QUIET);
}

export async function deleteAnnotation(id: number): Promise<void> {
  await getBackendSrv().delete(`${ANNOTATIONS_URL}/${id}`, undefined, QUIET);
}
