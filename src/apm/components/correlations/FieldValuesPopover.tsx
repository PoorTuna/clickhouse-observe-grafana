/**
 * "Show top 10 field values" popover of a correlation row (DC-TXN-09): the most frequent values of
 * the field in a stable sample of the group. The query runs only while the popover is open.
 */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { IconButton, Toggletip, useStyles2 } from '@grafana/ui';
import { useApm } from '../../ApmContext';
import { AttributeScope, fieldTopValuesQuery } from '../../contracts/correlations';
import { GroupInput } from '../../contracts/transaction';
import { useContract } from '../../contracts/useContract';

interface Props {
  group: GroupInput;
  field: string;
  scope: AttributeScope;
}

export function FieldValuesPopover({ group, field, scope }: Props) {
  const label = `Show top 10 field values for ${field}`;
  return (
    <Toggletip title={field} content={<TopValues group={group} field={field} scope={scope} />} closeButton placement="bottom-start">
      <IconButton name="search" size="sm" aria-label={label} title={label} data-testid="apm-correlation-field-values" />
    </Toggletip>
  );
}

function TopValues({ group, field, scope }: Props) {
  const styles = useStyles2(getStyles);
  const { config, search, refreshNonce } = useApm();
  const state = useContract(fieldTopValuesQuery(group, field, scope), config.datasourceUid, search.timeRange, refreshNonce);
  if (state.error) {
    return <div>{state.error}</div>;
  }
  if (!state.data) {
    return <div>Loading...</div>;
  }
  const { values, sampleSize } = state.data;
  return (
    <div className={styles.box}>
      <div className={styles.heading}>Top values</div>
      {values.length === 0 && <div className={styles.note}>No values</div>}
      {values.map((v) => (
        <div key={v.value} className={styles.row}>
          <span className={styles.value}>{v.value}</span>
          <span>{sampleSize > 0 ? `${((v.count / sampleSize) * 100).toFixed(1)}%` : ''}</span>
        </div>
      ))}
      <div className={styles.note}>Calculated from {sampleSize.toLocaleString('en-US')} records.</div>
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  box: css`
    display: flex;
    flex-direction: column;
    gap: ${theme.spacing(0.5)};
    max-width: 360px;
  `,
  heading: css`
    font-weight: ${theme.typography.fontWeightMedium};
  `,
  row: css`
    display: flex;
    justify-content: space-between;
    gap: ${theme.spacing(2)};
  `,
  value: css`
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  note: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
});
