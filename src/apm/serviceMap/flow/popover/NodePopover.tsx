/** Click popover of a map node (Kibana APM-DEPMAP-09): stats, group members and the hand-off buttons. */
import React, { useEffect, useMemo } from 'react';
import { Button, IconButton, LinkButton, useStyles2 } from '@grafana/ui';
import { useApm } from '../../../ApmContext';
import { serviceResourcesQuery } from '../../../contracts/mapResources';
import { metricConditions } from '../../../contracts/metrics';
import { useContract } from '../../../contracts/useContract';
import { NodePopoverProps } from '../model';
import { MiniCharts } from './MiniCharts';
import { popoverStyles } from './Popover.styles';
import { nodeSparkScope } from './sparkScope';
import {
  approximateNote,
  callStats,
  nodeAriaLabel,
  nodeNotes,
  nodeSubtitle,
  POPOVER_LABEL,
  resourceStats,
  StatLine,
} from './stats';

export function NodePopover({
  node,
  scale,
  links,
  alerts,
  onHide,
  dependencyIds = [],
  connectionsHint,
  onDiagnose,
  onClose,
}: NodePopoverProps) {
  const styles = useStyles2(popoverStyles);
  useEscape(onClose);
  const isGroup = node.kind === 'group';
  const resources = useServiceResources(node.kind === 'service' ? node.name : undefined);
  return (
    <div className={styles.card} role="dialog" aria-label={nodeAriaLabel(node.name)} data-testid="apm-map-node-popover">
      <div className={styles.header}>
        <div>
          <h4 className={styles.title}>{node.name}</h4>
          <div className={styles.subtitle}>{nodeSubtitle(node)}</div>
        </div>
        <IconButton
          name="times"
          aria-label={POPOVER_LABEL.close}
          onClick={onClose}
          data-testid="apm-map-popover-close"
        />
      </div>
      {isGroup ? (
        <>
          <div className={styles.statLabel}>{POPOVER_LABEL.members}</div>
          <ul className={styles.list} data-testid="apm-map-popover-members">
            {(node.members ?? []).map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </>
      ) : (
        <StatList
          stats={[
            ...callStats(node.calls, node.failed, node.latencyMs, scale, node.quantiles),
            ...resourceStats(resources),
          ]}
        />
      )}
      {!isGroup && <MiniCharts scope={nodeSparkScope(node)} />}
      {connectionsHint && (
        <p className={styles.note} data-testid="apm-map-popover-missing">
          {connectionsHint}{' '}
          {onDiagnose && (
            <Button
              size="sm"
              variant="secondary"
              fill="text"
              onClick={onDiagnose}
              data-testid="apm-map-popover-diagnose"
            >
              {POPOVER_LABEL.diagnose}
            </Button>
          )}
        </p>
      )}
      {!!alerts?.count && (
        <p className={styles.note} data-testid="apm-map-popover-alerts">
          <a href={alerts.href}>
            {alerts.count} active alert{alerts.count === 1 ? '' : 's'}
          </a>
        </p>
      )}
      {!isGroup && approximateNote(scale) && <p className={styles.note}>{approximateNote(scale)}</p>}
      {nodeNotes(node).map((n) => (
        <p key={n} className={styles.note}>
          {n}
        </p>
      ))}
      <div className={styles.actions}>
        {!isGroup && (
          <LinkButton size="sm" variant="primary" href={links.details} data-testid="apm-map-popover-details">
            {node.kind === 'service' ? POPOVER_LABEL.detailsService : POPOVER_LABEL.detailsDependency}
          </LinkButton>
        )}
        {!isGroup && (
          <LinkButton size="sm" variant="secondary" href={links.focus} data-testid="apm-map-popover-focus">
            {POPOVER_LABEL.focus}
          </LinkButton>
        )}
        <LinkButton size="sm" variant="secondary" href={links.discover} data-testid="apm-map-popover-discover">
          {POPOVER_LABEL.discover}
        </LinkButton>
        {onHide && (
          <Button size="sm" variant="secondary" fill="text" icon="eye-slash" onClick={() => onHide([node.id])} data-testid="apm-map-popover-hide">
            Hide node
          </Button>
        )}
        {onHide && dependencyIds.length > 0 && (
          <Button
            size="sm"
            variant="secondary"
            fill="text"
            icon="eye-slash"
            onClick={() => onHide(dependencyIds)}
            data-testid="apm-map-popover-hide-deps"
          >
            Hide its dependencies ({dependencyIds.length})
          </Button>
        )}
      </div>
    </div>
  );
}

/** CPU and memory of a service from the latest minutes of its metrics; loads once, when the popover opens. */
function useServiceResources(service: string | undefined) {
  const { config, database, conditions, search, refreshNonce } = useApm();
  const fits = useMemo(() => metricConditions(conditions), [conditions]);
  const query = service
    ? serviceResourcesQuery({ database, service, conditions: fits, instances: [], bucketSeconds: 0, split: false })
    : null;
  return useContract(query, config.datasourceUid, search.timeRange, refreshNonce).data;
}

export function StatList({ stats }: { stats: StatLine[] }) {
  const styles = useStyles2(popoverStyles);
  return (
    <dl className={styles.stats}>
      {stats.map((s) => (
        <React.Fragment key={s.label}>
          <dt className={styles.statLabel}>{s.label}</dt>
          <dd className={styles.statValue}>{s.value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** Escape closes the popover (Kibana: "Popover closed"). */
export function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}
