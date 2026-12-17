/** "Annotations" panel on the service overview: the stored annotations, and add / edit / delete for those who may. */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { dateTime, GrafanaTheme2 } from '@grafana/data';
import { Button, IconButton, Input, useStyles2 } from '@grafana/ui';
import { createAnnotation, deleteAnnotation, updateAnnotation } from './api';
import { AnnotationDraft, canAnnotate, canModify, StoredAnnotation, toPayload } from './model';
import { currentUser } from './useStoredAnnotations';

interface Props {
  service: string;
  environment: string | undefined;
  items: StoredAnnotation[];
  onChanged: () => void;
}

const TIME_FORMAT = 'YYYY-MM-DD HH:mm';

export function AnnotationsPanel({ service, environment, items, onChanged }: Props) {
  const styles = useStyles2(getStyles);
  const user = currentUser();
  const [editing, setEditing] = useState<StoredAnnotation | 'new' | undefined>();
  const [failed, setFailed] = useState(false);

  const save = async (draft: AnnotationDraft) => {
    try {
      const existing = editing !== 'new' ? editing : undefined;
      const payload = toPayload(draft, service, existing ? existing.environment : environment);
      if (existing) {
        await updateAnnotation(existing.id, payload);
      } else {
        await createAnnotation(payload);
      }
      setEditing(undefined);
      setFailed(false);
      onChanged();
    } catch {
      setFailed(true);
    }
  };
  const remove = async (a: StoredAnnotation) => {
    try {
      await deleteAnnotation(a.id);
      setFailed(false);
      onChanged();
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className={styles.panel} data-testid="apm-annotations-panel">
      <div className={styles.header}>
        <h3 className={styles.title}>Annotations</h3>
        {canAnnotate(user?.orgRole) && !editing && (
          <Button
            size="sm"
            variant="secondary"
            icon="plus"
            data-testid="apm-annotation-add"
            onClick={() => setEditing('new')}
          >
            Add annotation
          </Button>
        )}
      </div>
      {failed && <div className={styles.error}>The annotation could not be saved.</div>}
      {editing && (
        <AnnotationForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? undefined : editing}
          onSave={save}
          onCancel={() => setEditing(undefined)}
        />
      )}
      {items.length === 0 && !editing && <div className={styles.empty}>No annotations in this range.</div>}
      {items.map((a) => (
        <div key={a.id} className={styles.row} data-testid="apm-annotation-row">
          <span className={styles.when}>{whenLabel(a)}</span>
          <span className={styles.text}>{a.text}</span>
          {a.tags.map((t) => (
            <span key={t} className={styles.tag}>
              {t}
            </span>
          ))}
          {canModify(a, user) && (
            <span className={styles.actions}>
              <IconButton name="pen" size="sm" tooltip="Edit annotation" onClick={() => setEditing(a)} />
              <IconButton
                name="trash-alt"
                size="sm"
                tooltip="Delete annotation"
                data-testid="apm-annotation-delete"
                onClick={() => remove(a)}
              />
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function AnnotationForm({
  initial,
  onSave,
  onCancel,
}: {
  initial?: StoredAnnotation;
  onSave: (d: AnnotationDraft) => void;
  onCancel: () => void;
}) {
  const styles = useStyles2(getStyles);
  const [from, setFrom] = useState(() => formatTime(initial?.time ?? Date.now()));
  const [to, setTo] = useState(initial?.end === undefined ? '' : formatTime(initial.end));
  const [text, setText] = useState(initial?.text ?? '');
  const [tags, setTags] = useState((initial?.tags ?? []).join(', '));
  const start = parseTime(from);
  const end = to.trim() ? parseTime(to) : undefined;
  const valid = start !== undefined && text.trim() !== '' && (to.trim() === '' || (end !== undefined && end > start));
  return (
    <div className={styles.form}>
      <Input
        width={20}
        value={from}
        aria-label="Annotation time"
        placeholder={TIME_FORMAT}
        onChange={(e) => setFrom(e.currentTarget.value)}
      />
      <Input
        width={20}
        value={to}
        aria-label="Annotation end time"
        placeholder="End (optional)"
        onChange={(e) => setTo(e.currentTarget.value)}
      />
      <Input
        width={30}
        value={text}
        aria-label="Annotation text"
        placeholder="Text"
        onChange={(e) => setText(e.currentTarget.value)}
      />
      <Input
        width={24}
        value={tags}
        aria-label="Annotation tags"
        placeholder="Tags, comma separated"
        onChange={(e) => setTags(e.currentTarget.value)}
      />
      <Button
        size="sm"
        disabled={!valid}
        data-testid="apm-annotation-save"
        onClick={() => onSave({ time: start!, end, text, tags: tags.split(',') })}
      >
        Save
      </Button>
      <Button size="sm" variant="secondary" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function formatTime(ms: number): string {
  return dateTime(ms).format(TIME_FORMAT);
}

function parseTime(value: string): number | undefined {
  const text = value.trim();
  const d = dateTime(text, TIME_FORMAT);
  // Strict: the parsed time must print back as typed.
  return d.isValid() && d.format(TIME_FORMAT) === text ? d.valueOf() : undefined;
}

function whenLabel(a: StoredAnnotation): string {
  return a.end === undefined ? formatTime(a.time) : `${formatTime(a.time)} - ${formatTime(a.end)}`;
}

function getStyles(theme: GrafanaTheme2) {
  return {
    panel: css({
      border: `1px solid ${theme.colors.border.weak}`,
      borderRadius: theme.shape.radius.default,
      padding: theme.spacing(1, 1.5),
    }),
    header: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), marginBottom: theme.spacing(0.5) }),
    title: css({ margin: 0, fontSize: theme.typography.h5.fontSize, flex: 1 }),
    empty: css({ color: theme.colors.text.secondary }),
    error: css({ color: theme.colors.error.text }),
    form: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(1), marginBottom: theme.spacing(1) }),
    row: css({ display: 'flex', alignItems: 'center', gap: theme.spacing(1), padding: theme.spacing(0.25, 0) }),
    when: css({ color: theme.colors.text.secondary, whiteSpace: 'nowrap' }),
    text: css({ flex: 1 }),
    tag: css({
      background: theme.colors.background.secondary,
      borderRadius: theme.shape.radius.default,
      padding: theme.spacing(0, 0.75),
    }),
    actions: css({ display: 'flex', gap: theme.spacing(0.5) }),
  };
}
