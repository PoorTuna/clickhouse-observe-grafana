/** Styles shared by the three node components: label under the shape, outlines, hidden handles. */
import { css } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';

export const LABEL_MAX_WIDTH = 140;

export function getNodeStyles(theme: GrafanaTheme2) {
  return {
    wrap: css({
      position: 'relative',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      cursor: 'pointer',
    }),
    shape: css({
      position: 'relative',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      boxSizing: 'border-box',
      background: theme.colors.background.primary,
      color: theme.colors.text.primary,
      fontWeight: theme.typography.fontWeightBold,
      transition: 'box-shadow 0.15s',
    }),
    round: css({ borderRadius: '50%' }),
    square: css({ borderRadius: theme.shape.radius.default }),
    diamond: css({ transform: 'rotate(45deg)', borderRadius: theme.shape.radius.default }),
    upright: css({ transform: 'rotate(-45deg)', display: 'flex' }),
    stack: css({
      position: 'absolute',
      inset: 0,
      boxSizing: 'border-box',
      borderRadius: theme.shape.radius.default,
      border: `2px solid ${theme.colors.border.strong}`,
      background: theme.colors.background.secondary,
    }),
    alerting: css({ boxShadow: `0 0 0 3px ${theme.colors.error.main}` }),
    alertBadge: css({
      position: 'absolute',
      top: -8,
      right: -8,
      minWidth: 18,
      height: 18,
      padding: theme.spacing(0, 0.5),
      borderRadius: 9,
      boxSizing: 'border-box',
      background: theme.colors.error.main,
      color: theme.colors.error.contrastText,
      fontSize: theme.typography.bodySmall.fontSize,
      lineHeight: '18px',
      textAlign: 'center',
    }),
    focused: css({ boxShadow: `0 0 0 3px ${theme.colors.primary.main}` }),
    matched: css({ boxShadow: `0 0 0 3px ${theme.colors.info.main}, 0 0 10px ${theme.colors.info.main}` }),
    selected: css({ boxShadow: `0 0 0 3px ${theme.colors.text.primary}` }),
    label: css({
      marginTop: theme.spacing(0.75),
      maxWidth: LABEL_MAX_WIDTH,
      fontSize: 12,
      lineHeight: 1.2,
      textAlign: 'center',
      color: theme.colors.text.primary,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      textShadow: `0 0 3px ${theme.colors.background.canvas}, 0 0 3px ${theme.colors.background.canvas}`,
    }),
    handle: css({ opacity: 0, width: 1, height: 1, minWidth: 0, minHeight: 0, border: 0 }),
  };
}
