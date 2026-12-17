import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';

export function popoverStyles(theme: GrafanaTheme2) {
  return {
    card: css({
      minWidth: 260,
      maxWidth: 360,
      padding: theme.spacing(1.5),
      background: theme.colors.background.primary,
      border: `1px solid ${theme.colors.border.medium}`,
      borderRadius: theme.shape.radius.default,
      boxShadow: theme.shadows.z3,
      color: theme.colors.text.primary,
    }),
    header: css({ display: 'flex', justifyContent: 'space-between', gap: theme.spacing(1), alignItems: 'flex-start' }),
    title: css({ margin: 0, fontSize: theme.typography.h5.fontSize, wordBreak: 'break-word' }),
    subtitle: css({ color: theme.colors.text.secondary, fontSize: theme.typography.bodySmall.fontSize }),
    stats: css({
      display: 'grid',
      gridTemplateColumns: 'auto auto',
      gap: theme.spacing(0.5, 2),
      margin: theme.spacing(1.5, 0),
    }),
    statLabel: css({ color: theme.colors.text.secondary }),
    statValue: css({ margin: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }),
    note: css({
      color: theme.colors.text.secondary,
      fontSize: theme.typography.bodySmall.fontSize,
      margin: theme.spacing(0, 0, 1),
    }),
    list: css({ margin: theme.spacing(0.5, 0, 1.5), paddingLeft: theme.spacing(2), maxHeight: 160, overflowY: 'auto' }),
    actions: css({ display: 'flex', flexWrap: 'wrap', gap: theme.spacing(1) }),
  };
}
