/**
 * Shared database statement renderer: SQL pretty-printed and keyword highlighted with theme colours,
 * monospace, wrapped, with a copy button and a "normalised" toggle. Used by the span flyout and the
 * Databases pages.
 *
 *   <DbStatement statement={sql} />                       full view with toolbar
 *   <DbStatement statement={sql} compact maxChars={120} /> one truncated line, no toolbar (table cells)
 */
import React, { useMemo, useState } from 'react';
import { css, cx } from '@emotion/css';
import { GrafanaTheme2 } from '@grafana/data';
import { IconButton, Switch, useStyles2 } from '@grafana/ui';
import { formatSql, highlight, normalizeStatement, Token, TokenType } from '../dbStatement/format';
import { isCommandSystem } from '../sql/dbStatement';

interface Props {
  statement: string;
  /** Single truncated line without toolbar. */
  compact?: boolean;
  /** Compact mode: characters shown before the ellipsis. */
  maxChars?: number;
  /** Start with the normalised form (literals replaced). */
  normalized?: boolean;
  /** Hide the normalised toggle (the statement is already normalised). */
  hideToggle?: boolean;
  /** The span's db.system: a command system (redis ...) is never formatted or normalised as SQL. */
  system?: string;
  maxHeight?: number;
}

const DEFAULT_MAX_CHARS = 160;
const DEFAULT_MAX_HEIGHT = 320;
const COPIED_MS = 1500;

export function DbStatement({
  statement,
  compact,
  maxChars = DEFAULT_MAX_CHARS,
  normalized = false,
  hideToggle,
  system,
  maxHeight = DEFAULT_MAX_HEIGHT,
}: Props) {
  const styles = useStyles2(getStyles);
  const command = system !== undefined && isCommandSystem(system);
  const [norm, setNorm] = useState(normalized);
  const [copied, setCopied] = useState(false);
  const shown = useMemo(() => (norm ? normalizeStatement(statement, command) : statement), [norm, statement, command]);
  const text = useMemo(
    () => (compact ? oneLine(shown, maxChars) : formatSql(shown, command)),
    [compact, shown, maxChars, command]
  );
  const tokens = useMemo(() => highlight(text, command), [text, command]);

  if (compact) {
    return (
      <code className={cx(styles.code, styles.compact)} data-testid="apm-db-statement">
        <Tokens tokens={tokens} />
      </code>
    );
  }
  return (
    <div className={styles.wrap} data-testid="apm-db-statement">
      <div className={styles.toolbar}>
        {!hideToggle && (
          <label className={styles.toggle}>
            <Switch value={norm} onChange={(e) => setNorm(e.currentTarget.checked)} aria-label="Normalised" />
            Normalised
          </label>
        )}
        <IconButton
          name={copied ? 'check' : 'copy'}
          tooltip={copied ? 'Copied' : 'Copy statement'}
          onClick={() => {
            navigator.clipboard?.writeText(shown).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), COPIED_MS);
            });
          }}
        />
      </div>
      <pre className={styles.code} style={{ maxHeight }}>
        <Tokens tokens={tokens} />
      </pre>
    </div>
  );
}

function Tokens({ tokens }: { tokens: Token[] }) {
  const styles = useStyles2(getStyles);
  return (
    <>
      {tokens.map((t, i) => (
        <span key={i} className={TOKEN_CLASS[t.type] ? styles[TOKEN_CLASS[t.type] as TokenStyle] : undefined}>
          {t.text}
        </span>
      ))}
    </>
  );
}

type TokenStyle = 'keyword' | 'string' | 'number' | 'comment' | 'param' | 'ident';
const TOKEN_CLASS: Partial<Record<TokenType, TokenStyle>> = {
  keyword: 'keyword',
  string: 'string',
  number: 'number',
  comment: 'comment',
  param: 'param',
  ident: 'ident',
};

function oneLine(statement: string, maxChars: number): string {
  const flat = statement.replace(/\s+/g, ' ').trim();
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat;
}

function getStyles(theme: GrafanaTheme2) {
  return {
    wrap: css({
      border: `1px solid ${theme.colors.border.weak}`,
      borderRadius: theme.shape.radius.default,
      background: theme.colors.background.secondary,
    }),
    toolbar: css({
      display: 'flex',
      justifyContent: 'flex-end',
      alignItems: 'center',
      gap: theme.spacing(1.5),
      padding: theme.spacing(0.5, 1),
      borderBottom: `1px solid ${theme.colors.border.weak}`,
      color: theme.colors.text.secondary,
      fontSize: theme.typography.bodySmall.fontSize,
    }),
    toggle: css({ display: 'inline-flex', alignItems: 'center', gap: theme.spacing(0.75), margin: 0 }),
    code: css({
      margin: 0,
      padding: theme.spacing(1),
      fontFamily: theme.typography.fontFamilyMonospace,
      fontSize: theme.typography.bodySmall.fontSize,
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      overflow: 'auto',
      background: 'transparent',
      color: theme.colors.text.primary,
    }),
    compact: css({ display: 'block', padding: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }),
    keyword: css({ color: theme.visualization.getColorByName('blue'), fontWeight: theme.typography.fontWeightMedium }),
    string: css({ color: theme.visualization.getColorByName('green') }),
    number: css({ color: theme.visualization.getColorByName('orange') }),
    param: css({ color: theme.visualization.getColorByName('purple') }),
    ident: css({ color: theme.colors.text.primary }),
    comment: css({ color: theme.colors.text.secondary, fontStyle: 'italic' }),
  };
}
