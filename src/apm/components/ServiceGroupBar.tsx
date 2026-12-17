/**
 * Header shown while a service group is open (`sgroup` in the URL): breadcrumb back to the groups
 * list, the group's name and description, Edit group (Editors) and a way back to all services.
 */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Alert, Button, LinkButton, useStyles2 } from '@grafana/ui';
import { useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { useApm } from '../ApmContext';
import { APM_ROUTE, APM_URL } from '../constants';
import { groupById } from '../serviceGroups';
import { useApmSettings } from '../settings';
import { currentUserCanEditApm } from '../settingsStore';
import { ServiceGroupFlyout } from './ServiceGroupFlyout';

export function ServiceGroupBar() {
  const styles = useStyles2(getStyles);
  const { search } = useApm();
  const settings = useApmSettings();
  const location = useLocation();
  const [editing, setEditing] = useState(false);
  const id = search.get(APM_URL.serviceGroup);
  const group = groupById(settings.serviceGroups, id);
  if (!id) {
    return null;
  }
  const without = (): string => {
    const p = new URLSearchParams(location.search);
    p.delete(APM_URL.serviceGroup);
    return p.toString();
  };
  const listHref = `${prefixRoute(`${APM_ROUTE}/service-groups`)}?${without()}`;
  if (!group) {
    return (
      <Alert severity="warning" title="This service group no longer exists" data-testid="apm-group-missing">
        <LinkButton size="sm" variant="secondary" href={`${prefixRoute(`${APM_ROUTE}/services`)}?${without()}`}>
          Show all services
        </LinkButton>
      </Alert>
    );
  }
  return (
    <div className={styles.bar} data-testid="apm-group-bar">
      <a href={listHref}>Service groups</a>
      <span className={styles.muted}>›</span>
      <span className={styles.dot} style={{ background: group.color }} />
      <strong data-testid="apm-group-title">{group.name}</strong>
      {group.description && <span className={styles.muted}>{group.description}</span>}
      <span className={styles.spacer} />
      {currentUserCanEditApm() && (
        <Button size="sm" variant="secondary" icon="pen" onClick={() => setEditing(true)} data-testid="apm-group-edit">
          Edit group
        </Button>
      )}
      <LinkButton
        size="sm"
        variant="secondary"
        href={`${prefixRoute(`${APM_ROUTE}/services`)}?${without()}`}
        data-testid="apm-group-all-services"
      >
        All services
      </LinkButton>
      {editing && <ServiceGroupFlyout group={group} onClose={() => setEditing(false)} />}
    </div>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  bar: css`
    display: flex;
    align-items: center;
    gap: ${theme.spacing(1)};
  `,
  dot: css`
    width: 12px;
    height: 12px;
    border-radius: 50%;
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
  `,
  spacer: css`
    flex: 1;
  `,
});
