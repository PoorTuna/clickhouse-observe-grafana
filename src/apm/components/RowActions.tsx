/**
 * The kebab at the end of an APM table row (Kibana's row "Actions"): open, Discover, logs, create
 * rule, service map, copy. The items come from `buildRowActions`; a rule item opens the same rule
 * flyout as the header Alerts menu, prefilled from the row. Clicks stay inside: they must not reach
 * the row's own link or the column sort.
 */
import React, { useState } from 'react';
import { locationService } from '@grafana/runtime';
import { Dropdown, IconButton, Menu } from '@grafana/ui';
import { useLocation } from 'react-router-dom';
import { useApm } from '../ApmContext';
import { RuleFlyout } from '../alerts/RuleFlyout';
import { RuleParams } from '../alerts/types';
import { buildRowActions, nameOf, RowActionItem, RowActionRun, RowTarget } from '../rowActions';
import { useLogsScope } from '../state/useLogsScope';

/** Column settings for the actions column of an InteractiveTable: narrow, right-aligned, not sortable. */
export const ROW_ACTIONS_COLUMN = { id: 'actions', header: '', disableSortBy: true, disableGrow: true } as const;

export function RowActions({ target }: { target: RowTarget }) {
  const { view, search } = useApm();
  const logsView = useLogsScope().view;
  const location = useLocation();
  const [draft, setDraft] = useState<RuleParams>();
  const items = buildRowActions(target, {
    locationSearch: location.search,
    scope: { view, search: search.search, filters: search.filters, timeRange: search.timeRange },
    search,
    environment: search.environment,
    logsView,
  });
  const name = nameOf(target);
  const run = (action: RowActionRun) => {
    if (action.type === 'navigate') {
      locationService.push(action.url);
    } else if (action.type === 'rule') {
      setDraft(action.params);
    } else {
      copyText(action.text);
    }
  };

  const menu = (
    <Menu>
      {sections(items).map(([section, group]) => {
        const entries = group.map((item) => (
          <Menu.Item
            key={item.id}
            label={item.label}
            testId={`apm-row-action-${item.id}`}
            onClick={() => run(item.run)}
          />
        ));
        return section ? (
          <Menu.Group key={section} label={section}>
            {entries}
          </Menu.Group>
        ) : (
          <React.Fragment key={`main-${group[0].id}`}>{entries}</React.Fragment>
        );
      })}
    </Menu>
  );

  return (
    <span onClick={stop} onKeyDown={stop} role="presentation">
      <Dropdown overlay={menu} placement="bottom-end">
        <IconButton name="ellipsis-v" size="md" aria-label={`Actions for ${name}`} data-testid="apm-row-actions" />
      </Dropdown>
      {draft && <RuleFlyout initial={draft} onClose={() => setDraft(undefined)} onSaved={() => setDraft(undefined)} />}
    </span>
  );
}

function stop(e: React.SyntheticEvent) {
  e.stopPropagation();
}

/** Consecutive items of one section form a group. */
function sections(items: RowActionItem[]): Array<[string, RowActionItem[]]> {
  const groups: Array<[string, RowActionItem[]]> = [];
  items.forEach((i) => {
    const last = groups[groups.length - 1];
    if (last && last[0] === i.section) {
      last[1].push(i);
    } else {
      groups.push([i.section, [i]]);
    }
  });
  return groups;
}

function copyText(text: string) {
  navigator.clipboard?.writeText(text).catch(() => undefined);
}
