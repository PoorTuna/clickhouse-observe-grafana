/** A dependency's name cell: type icon and a link (dependency page, service overview or operation). */
import React from 'react';
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { Icon, IconName, useStyles2 } from '@grafana/ui';
import { Link } from 'react-router-dom';

interface Props {
  name: string;
  to: { pathname: string; search: string };
  /** Kibana's span.type; undefined for rows that are not dependencies (operations). */
  type?: string;
  isService?: boolean;
  subtype?: string;
}

const TYPE_ICONS: Record<string, IconName> = {
  db: 'database',
  messaging: 'exchange-alt',
  external: 'globe',
};
const SERVICE_ICON: IconName = 'sitemap';

export function DependencyName({ name, to, type, isService, subtype }: Props) {
  const styles = useStyles2(getStyles);
  const icon = isService ? SERVICE_ICON : TYPE_ICONS[type ?? ''];
  return (
    <span className={styles.cell}>
      {icon && <Icon name={icon} className={styles.icon} title={isService ? 'Service' : [type, subtype].filter(Boolean).join('/')} />}
      <Link className={styles.link} to={to}>
        {name}
      </Link>
    </span>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  cell: css`
    display: inline-flex;
    align-items: center;
    gap: ${theme.spacing(1)};
    min-width: 0;
  `,
  icon: css`
    color: ${theme.colors.text.secondary};
    flex-shrink: 0;
  `,
  link: css`
    color: ${theme.colors.text.link};
    font-weight: ${theme.typography.fontWeightMedium};
    overflow: hidden;
    text-overflow: ellipsis;
    &:hover {
      text-decoration: underline;
    }
  `,
});
