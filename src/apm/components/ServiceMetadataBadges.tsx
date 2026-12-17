/** Kibana's service header metadata: compact icon badges (runtime, SDK, container, host / cloud, instances), each opening a popover. */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, IconName, Toggletip, useStyles2 } from '@grafana/ui';
import { useApm } from '../ApmContext';
import { BadgeKind, metadataBadges, MetadataBadge, serviceMetadataQuery } from '../contracts/serviceMetadata';
import { useContract } from '../contracts/useContract';

const BADGE_ICON: Record<BadgeKind, IconName> = {
  language: 'code-branch',
  sdk: 'brackets-curly',
  container: 'cube',
  host: 'cloud',
  instances: 'layer-group',
};

export function ServiceMetadataBadges({ service }: { service: string }) {
  const styles = useStyles2(getStyles);
  const { config, database, search, refreshNonce } = useApm();
  const meta = useContract(
    serviceMetadataQuery({ database, tracesTable: config.logsTable, service }),
    config.datasourceUid,
    search.timeRange,
    refreshNonce
  );
  const badges = meta.data ? metadataBadges(meta.data) : [];
  if (badges.length === 0) {
    return null;
  }
  return (
    <span className={styles.row} data-testid="apm-service-metadata">
      {badges.map((badge) => (
        <MetadataBadgeButton key={badge.kind} badge={badge} />
      ))}
    </span>
  );
}

function MetadataBadgeButton({ badge }: { badge: MetadataBadge }) {
  const styles = useStyles2(getStyles);
  return (
    <Toggletip
      title={badge.label}
      closeButton={false}
      placement="bottom-start"
      content={
        <dl className={styles.details} data-testid={`apm-service-metadata-${badge.kind}-popover`}>
          {badge.rows.map((r) => (
            <React.Fragment key={r.label}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </React.Fragment>
          ))}
        </dl>
      }
    >
      <button
        type="button"
        className={styles.badge}
        aria-label={badge.label}
        data-testid={`apm-service-metadata-${badge.kind}`}
      >
        <Icon name={BADGE_ICON[badge.kind]} size="sm" />
        <span>{badge.label}</span>
      </button>
    </Toggletip>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  row: css`
    display: inline-flex;
    flex-wrap: wrap;
    gap: ${theme.spacing(0.5)};
    align-items: center;
  `,
  badge: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(0.5)};
    padding: ${theme.spacing(0.25, 0.75)};
    border: 1px solid ${theme.colors.border.medium};
    border-radius: ${theme.shape.radius.pill};
    background: ${theme.colors.background.secondary};
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
    cursor: pointer;
  `,
  details: css`
    display: grid;
    grid-template-columns: auto 1fr;
    gap: ${theme.spacing(0.5, 2)};
    margin: 0;
    dt {
      color: ${theme.colors.text.secondary};
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
  `,
});
