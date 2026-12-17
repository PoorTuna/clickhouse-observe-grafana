/**
 * Service groups list (APM-GLOBAL-10): one card per saved group (name, description, service count of
 * the last 24 hours, colour), a filter and sort, and Create group for Editors. A card opens the
 * inventory scoped to the group (`sgroup` in the URL).
 */
import React, { useState } from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Button, Input, RadioButtonGroup, useStyles2 } from '@grafana/ui';
import { Link, useLocation } from 'react-router-dom';
import { prefixRoute } from '../../utils/utils.routing';
import { ServiceGroupFlyout } from '../components/ServiceGroupFlyout';
import { APM_ROUTE, APM_URL } from '../constants';
import { groupInitial, GroupSort, ServiceGroup, visibleGroups } from '../serviceGroups';
import { useApmSettings } from '../settings';
import { currentUserCanEditApm } from '../settingsStore';
import { useGroupServices } from '../state/useGroupServices';

const SORT_OPTIONS: Array<{ label: string; value: GroupSort }> = [
  { label: 'Recently added', value: 'recent' },
  { label: 'Alphabetical', value: 'alphabetical' },
];

export function ServiceGroupsPage() {
  const styles = useStyles2(getStyles);
  const settings = useApmSettings();
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<GroupSort>('recent');
  const [creating, setCreating] = useState(false);
  const canEdit = currentUserCanEditApm();
  const groups = settings.serviceGroups ?? [];
  const shown = visibleGroups(groups, filter, sort);

  return (
    <div data-testid="apm-service-groups">
      <div className={styles.toolbar}>
        <Input
          prefix="Filter"
          aria-label="Filter groups"
          placeholder="Filter groups"
          value={filter}
          onChange={(e) => setFilter(e.currentTarget.value)}
        />
        <RadioButtonGroup options={SORT_OPTIONS} value={sort} onChange={setSort} />
        {canEdit && (
          <Button icon="plus" onClick={() => setCreating(true)} data-testid="apm-group-create">
            Create group
          </Button>
        )}
      </div>
      {groups.length === 0 ? (
        <div className={styles.empty} data-testid="apm-groups-empty">
          <h4>No service groups</h4>
          Group and organise your services with a saved query.{canEdit ? ' Create a group to start.' : ''}
        </div>
      ) : (
        <>
          <div className={styles.count}>
            {shown.length} {shown.length === 1 ? 'group' : 'groups'} · Displayed service counts reflect the last 24 hours.
          </div>
          {shown.length === 0 && <div className={styles.empty}>No groups found for this filter</div>}
          <div className={styles.cards}>
            {shown.map((g) => (
              <GroupCard key={g.id} group={g} />
            ))}
          </div>
        </>
      )}
      {creating && <ServiceGroupFlyout onClose={() => setCreating(false)} />}
    </div>
  );
}

function GroupCard({ group }: { group: ServiceGroup }) {
  const styles = useStyles2(getStyles);
  const location = useLocation();
  const services = useGroupServices(group.query);
  const params = new URLSearchParams(location.search);
  params.set(APM_URL.serviceGroup, group.id);
  const count = services.data?.length;
  return (
    <Link
      className={styles.card}
      to={{ pathname: prefixRoute(`${APM_ROUTE}/services`), search: params.toString() }}
      data-testid={`apm-group-card-${group.name}`}
    >
      <span className={styles.avatar} style={{ background: group.color }}>
        {groupInitial(group.name)}
      </span>
      <span className={styles.cardBody}>
        <strong>{group.name}</strong>
        {group.description && <span className={styles.muted}>{group.description}</span>}
        <span className={styles.muted}>
          {services.queryError ? 'Invalid query' : count === undefined ? '…' : `${count} ${count === 1 ? 'service' : 'services'}`}
        </span>
      </span>
    </Link>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  toolbar: css`
    display: flex;
    gap: ${theme.spacing(2)};
    align-items: center;
    margin-bottom: ${theme.spacing(2)};
  `,
  count: css`
    color: ${theme.colors.text.secondary};
    margin-bottom: ${theme.spacing(1)};
  `,
  cards: css`
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: ${theme.spacing(2)};
  `,
  card: css`
    display: flex;
    gap: ${theme.spacing(2)};
    padding: ${theme.spacing(2)};
    border: 1px solid ${theme.colors.border.weak};
    border-radius: ${theme.shape.radius.default};
    color: ${theme.colors.text.primary};
    &:hover {
      border-color: ${theme.colors.border.strong};
    }
  `,
  cardBody: css`
    display: flex;
    flex-direction: column;
    min-width: 0;
  `,
  avatar: css`
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: ${theme.shape.radius.default};
    display: flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    font-weight: ${theme.typography.fontWeightBold};
  `,
  muted: css`
    color: ${theme.colors.text.secondary};
    font-size: ${theme.typography.bodySmall.fontSize};
  `,
  empty: css`
    padding: ${theme.spacing(4)};
    text-align: center;
    color: ${theme.colors.text.secondary};
  `,
});
