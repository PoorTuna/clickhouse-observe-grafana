/**
 * Create / edit flyout for a service group (APM-GLOBAL-11): name, description, colour and the KQL
 * query, with a live preview of the services the query selects (last 24 hours). Saving writes the
 * group into the APM settings and reloads (settingsStore.ts).
 */
import React, { useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Button, Drawer, Field, Input, LoadingPlaceholder, Stack, TextArea, useStyles2 } from '@grafana/ui';
import { errMsg } from '../../errMsg';
import { DEFAULT_GROUP_COLOR, groupError, GROUP_COLORS, newGroupId, ServiceGroup } from '../serviceGroups';
import { environmentsLabel } from '../servicesTable';
import { useApmSettings } from '../settings';
import { saveApmSettings } from '../settingsStore';
import { useGroupServices } from '../state/useGroupServices';

interface Props {
  /** The group to edit; undefined = create. */
  group?: ServiceGroup;
  onClose: () => void;
}

const PREVIEW_ROWS = 10;
const QUERY_HINT = 'KQL over the span columns and resource attributes that selects the services, e.g. ServiceName:checkout or ResourceAttributes.service.namespace:shop';

export function ServiceGroupFlyout({ group, onClose }: Props) {
  const styles = useStyles2(getStyles);
  const settings = useApmSettings();
  const stored = settings.serviceGroups ?? [];
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [color, setColor] = useState(group?.color ?? DEFAULT_GROUP_COLOR);
  const [query, setQuery] = useState(group?.query ?? '');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const preview = useGroupServices(query);
  const detailsError = groupError({ name, color });
  const matches = preview.data?.length ?? 0;
  const canSave = !detailsError && !preview.queryError && matches > 0 && !saving;

  const write = (groups: ServiceGroup[]) => {
    setSaving(true);
    setSaveError(undefined);
    saveApmSettings({ serviceGroups: groups })
      .then(() => window.location.reload())
      .catch((e) => {
        setSaveError(errMsg(e));
        setSaving(false);
      });
  };
  const onSave = () => {
    const next: ServiceGroup = {
      id: group?.id ?? newGroupId(),
      name: name.trim(),
      description: description.trim() || undefined,
      color,
      query: query.trim(),
      createdAt: group?.createdAt ?? new Date().toISOString(),
    };
    write(group ? stored.map((g) => (g.id === next.id ? next : g)) : [...stored, next]);
  };
  const onDelete = () => write(stored.filter((g) => g.id !== group?.id));

  return (
    <Drawer title={group ? 'Edit group' : 'Create group'} size="md" onClose={onClose}>
      <div data-testid="apm-group-flyout">
        <Field label="Name" invalid={name !== '' && !name.trim()} error="Please provide a valid name value">
          <Input aria-label="Group name" data-testid="apm-group-name" value={name} onChange={(e) => setName(e.currentTarget.value)} />
        </Field>
        <Field label="Description">
          <Input aria-label="Group description" value={description} onChange={(e) => setDescription(e.currentTarget.value)} />
        </Field>
        <Field label="Color">
          <div className={styles.swatches}>
            {GROUP_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${c}`}
                className={cx(styles.swatch, c === color && styles.swatchOn)}
                style={{ background: c }}
                onClick={() => setColor(c)}
              />
            ))}
            <Input aria-label="Group color" width={14} value={color} onChange={(e) => setColor(e.currentTarget.value)} />
          </div>
        </Field>
        <Field label="Query" description={QUERY_HINT} invalid={query !== '' && Boolean(preview.queryError)} error={preview.queryError ?? undefined}>
          <TextArea aria-label="Group query" data-testid="apm-group-query" rows={3} value={query} onChange={(e) => setQuery(e.currentTarget.value)} />
        </Field>
        <div className={styles.preview} data-testid="apm-group-preview">
          <Preview query={query} preview={preview} matches={matches} />
        </div>
        {saveError && (
          <Alert severity="error" title="The group could not be saved">
            {saveError}
          </Alert>
        )}
        <Stack gap={1} justifyContent="space-between">
          <div>
            {group && (
              <Button variant="destructive" icon="trash-alt" disabled={saving} onClick={onDelete} data-testid="apm-group-delete">
                Delete group
              </Button>
            )}
          </div>
          <Stack gap={1}>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!canSave} onClick={onSave} data-testid="apm-group-save">
              Save group
            </Button>
          </Stack>
        </Stack>
      </div>
    </Drawer>
  );
}

function Preview({ query, preview, matches }: { query: string; preview: ReturnType<typeof useGroupServices>; matches: number }) {
  const styles = useStyles2(getStyles);
  if (preview.queryError) {
    return <span className={styles.muted}>{query.trim() ? 'Fix the query to preview services' : 'Enter a query to select services'}</span>;
  }
  if (preview.error) {
    return (
      <Alert severity="error" title="The preview could not be loaded">
        {preview.error}
      </Alert>
    );
  }
  if (!preview.data) {
    return <LoadingPlaceholder text="Loading preview…" />;
  }
  return (
    <>
      <div data-testid="apm-group-preview-count">
        {matches} {matches === 1 ? 'service matches' : 'services match'} the query (last 24 hours)
      </div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th>Name</th>
            <th>Environments</th>
          </tr>
        </thead>
        <tbody>
          {preview.data.slice(0, PREVIEW_ROWS).map((r) => (
            <tr key={r.service}>
              <td>{r.service}</td>
              <td>{environmentsLabel(r.environments).text}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {matches > PREVIEW_ROWS && <span className={styles.muted}>and {matches - PREVIEW_ROWS} more</span>}
    </>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  swatches: css`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  swatch: css`
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 2px solid transparent;
    cursor: pointer;
  `,
  swatchOn: css`
    border-color: ${theme.colors.text.primary};
  `,
  preview: css`
    margin: ${theme.spacing(2, 0)};
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
  `,
  table: css`
    width: 100%;
    border-collapse: collapse;
    th,
    td {
      text-align: left;
      padding: ${theme.spacing(0.5, 1)};
      border-bottom: 1px solid ${theme.colors.border.weak};
    }
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
  `,
});
