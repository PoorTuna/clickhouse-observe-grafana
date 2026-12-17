/** Attributes tab of the span flyout: span attributes, resource attributes and scope, with a search box and a copy button per value. */
import React, { useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { CollapsableSection, Icon, IconButton, Input, useStyles2 } from '@grafana/ui';
import { KeyValue, SpanDetail } from '../../contracts/trace';
import { groupByPrefix, matchesAttribute } from './spanInfo';

interface Props {
  detail: SpanDetail;
}

export function SpanAttributes({ detail }: Props) {
  const styles = useStyles2(getStyles);
  const [needle, setNeedle] = useState('');
  const sections = useMemo(
    () =>
      [
        { group: 'span attributes', items: detail.spanAttributes },
        ...groupByPrefix(detail.resourceAttributes).map((g) => ({ group: `resource: ${g.group}`, items: g.items })),
        { group: 'scope', items: [{ key: 'scope.name', value: detail.scope }] },
      ]
        .map((s) => ({ ...s, items: s.items.filter((p) => p.value !== '' && matchesAttribute(p, needle)) }))
        .filter((s) => s.items.length > 0),
    [detail, needle]
  );
  const searching = needle.trim() !== '';
  return (
    <div data-testid="apm-span-metadata" className={styles.wrap}>
      <Input
        prefix={<Icon name="search" />}
        placeholder="Search attributes"
        aria-label="Search attributes"
        value={needle}
        onChange={(e) => setNeedle(e.currentTarget.value)}
      />
      {sections.length === 0 && <div className={styles.muted}>No attribute matches.</div>}
      {sections.map((s) => (
        <CollapsableSection
          key={`${s.group}-${searching}`}
          label={`${s.group} (${s.items.length})`}
          isOpen={searching || s.group === 'span attributes' || s.group === 'resource: service'}
        >
          <table className={styles.table}>
            <tbody>
              {s.items.map((p) => (
                <Row key={p.key} pair={p} />
              ))}
            </tbody>
          </table>
        </CollapsableSection>
      ))}
    </div>
  );
}

function Row({ pair }: { pair: KeyValue }) {
  const styles = useStyles2(getStyles);
  return (
    <tr className={styles.row}>
      <th>{pair.key}</th>
      <td>{pair.value}</td>
      <td className={styles.copy}>
        <IconButton
          name="copy"
          size="sm"
          tooltip="Copy value"
          onClick={() => navigator.clipboard?.writeText(pair.value)}
        />
      </td>
    </tr>
  );
}

function getStyles(theme: GrafanaTheme2) {
  return {
    wrap: css({ display: 'flex', flexDirection: 'column', gap: theme.spacing(1) }),
    muted: css({ color: theme.colors.text.secondary }),
    table: css({
      width: '100%',
      borderCollapse: 'collapse',
      'th, td': {
        textAlign: 'left',
        verticalAlign: 'top',
        padding: theme.spacing(0.5, 1),
        wordBreak: 'break-word',
        fontSize: theme.typography.bodySmall.fontSize,
      },
      th: { width: '36%', fontWeight: theme.typography.fontWeightMedium, color: theme.colors.text.secondary },
      td: { fontFamily: theme.typography.fontFamilyMonospace },
    }),
    row: css({
      borderBottom: `1px solid ${theme.colors.border.weak}`,
      '& td:last-child': { width: 28, opacity: 0 },
      '&:hover': { background: theme.colors.action.hover },
      '&:hover td:last-child, &:focus-within td:last-child': { opacity: 1 },
    }),
    copy: css({ textAlign: 'right' }),
  };
}
