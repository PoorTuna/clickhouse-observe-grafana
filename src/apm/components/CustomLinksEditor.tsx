/**
 * Custom links editor for the APM settings (APM-LIC-09): label, URL template and filters per link,
 * with a preview of the resolved URL against a sample transaction (the link's own filters override
 * the sample). Edits go through `onChange`; the Configuration page's Save stores them.
 */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Combobox, Field, IconButton, Input, Stack, useStyles2 } from '@grafana/ui';
import {
  CustomLink,
  customLinkError,
  CustomLinkFilter,
  LINK_FIELDS,
  LINK_VARIABLES,
  MAX_LINK_FILTERS,
  newLinkId,
  previewContext,
  resolveTemplate,
  unknownVariables,
} from '../customLinks';

interface Props {
  links: CustomLink[];
  onChange: (next: CustomLink[]) => void;
}

const FIELD_OPTIONS = LINK_FIELDS.map((f) => ({ value: f, label: f }));
const URL_PLACEHOLDER = 'https://tracker.example.com/search?trace={{trace.id}}';

export function CustomLinksEditor({ links, onChange }: Props) {
  const styles = useStyles2(getStyles);
  const update = (id: string, patch: Partial<CustomLink>) => onChange(links.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  return (
    <Field
      label="Custom links"
      description={`Shown in the Investigate menu of a transaction sample and a span. Placeholders: ${LINK_VARIABLES.map((v) => `{{${v}}}`).join(', ')}; each value is URL-encoded.`}
    >
      <div data-testid="apm-custom-links">
        {links.map((link) => (
          <LinkRow key={link.id} link={link} onChange={(patch) => update(link.id, patch)} onDelete={() => onChange(links.filter((l) => l.id !== link.id))} />
        ))}
        <Button
          variant="secondary"
          size="sm"
          icon="plus"
          className={styles.add}
          data-testid="apm-custom-link-add"
          onClick={() => onChange([...links, { id: newLinkId(), label: '', url: '', filters: [] }])}
        >
          Add custom link
        </Button>
      </div>
    </Field>
  );
}

function LinkRow({ link, onChange, onDelete }: { link: CustomLink; onChange: (patch: Partial<CustomLink>) => void; onDelete: () => void }) {
  const styles = useStyles2(getStyles);
  const error = customLinkError(link);
  const unknown = unknownVariables(link.url);
  const setFilter = (i: number, patch: Partial<CustomLinkFilter>) =>
    onChange({ filters: link.filters.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const free = LINK_FIELDS.filter((f) => !link.filters.some((x) => x.key === f));
  const preview = resolveTemplate(link.url, previewContext(link.filters));
  return (
    <div className={styles.row} data-testid="apm-custom-link-row">
      <Stack gap={1} alignItems="flex-start">
        <Input aria-label="Custom link label" width={24} placeholder="Label, e.g. Support tickets" value={link.label} onChange={(e) => onChange({ label: e.currentTarget.value })} />
        <Input aria-label="Custom link URL" width={60} placeholder={URL_PLACEHOLDER} value={link.url} onChange={(e) => onChange({ url: e.currentTarget.value })} />
        <IconButton name="trash-alt" tooltip="Delete custom link" aria-label="Delete custom link" onClick={onDelete} />
      </Stack>
      {link.filters.map((f, i) => (
        <Stack key={f.key} gap={1}>
          <Combobox
            aria-label="Custom link filter field"
            width={26}
            options={[{ value: f.key, label: f.key }, ...free.map((x) => ({ value: x, label: x }))]}
            value={f.key}
            onChange={(o) => setFilter(i, { key: o.value as CustomLinkFilter['key'] })}
          />
          <Input aria-label="Custom link filter value" width={30} placeholder="Value" value={f.value} onChange={(e) => setFilter(i, { value: e.currentTarget.value })} />
          <IconButton name="times" tooltip="Remove filter" aria-label="Remove filter" onClick={() => onChange({ filters: link.filters.filter((_, j) => j !== i) })} />
        </Stack>
      ))}
      {link.filters.length < MAX_LINK_FILTERS && (
        <Button
          variant="secondary"
          size="sm"
          fill="text"
          icon="filter"
          onClick={() => onChange({ filters: [...link.filters, { key: free[0] ?? FIELD_OPTIONS[0].value, value: '' }] })}
        >
          Add filter
        </Button>
      )}
      <div className={styles.preview} data-testid="apm-custom-link-preview">
        {error ? error : `Preview: ${preview}`}
        {unknown.length > 0 && ` (unknown placeholders resolve to empty: ${unknown.join(', ')})`}
      </div>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  row: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(1)};
    padding: ${theme.spacing(1)};
    margin-bottom: ${theme.spacing(1)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
  `,
  preview: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    word-break: break-all;
  `,
  add: css`
    margin-top: ${theme.spacing(0.5)};
  `,
});
