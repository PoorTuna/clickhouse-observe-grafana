/** The Comparison select of the pages that have no service header (dependencies): off / day / week before. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Combobox, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { APM_URL } from '../constants';
import { comparisonOf, comparisonOptions } from '../pages/ServicePage';

export function ComparisonSelect() {
  const styles = useStyles2(getStyles);
  const { search } = useApm();
  const comparison = comparisonOf(search.get(APM_URL.comparison), search.timeRange);
  return (
    <span className={styles.wrap}>
      <label className={styles.label} htmlFor="apm-dep-comparison">
        Comparison
      </label>
      <Combobox
        id="apm-dep-comparison"
        width={20}
        value={comparison.value}
        options={comparisonOptions(search.timeRange)}
        onChange={(o) => search.setApm({ [APM_URL.comparison]: o.value })}
      />
    </span>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  wrap: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  label: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    margin: 0;
  `,
});
