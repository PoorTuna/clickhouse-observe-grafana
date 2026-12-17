/**
 * Header "Alerts" menu (APM-SIG-09): Create threshold rule > Latency / Failed transaction rate,
 * Create error count rule, Manage rules. Rules are prefilled from the service, transaction type and
 * environment on screen. No anomaly entry (needs ML).
 */
import React, { useState } from 'react';
import { Button, Dropdown, Menu } from '@grafana/ui';
import { locationService } from '@grafana/runtime';
import { ALERT_API } from './constants';
import { defaultParams } from './ruleModel';
import { RuleFlyout } from './RuleFlyout';
import { AlertKind, RuleParams } from './types';

interface Props {
  service: string;
  environment: string;
  transactionType: string;
  /** Called after a rule is created (the Alerts tab reloads its list). */
  onCreated?: () => void;
}

export function AlertsMenu({ service, environment, transactionType, onCreated }: Props) {
  const [draft, setDraft] = useState<RuleParams>();
  const open = (kind: AlertKind) => setDraft(defaultParams(kind, { service, environment, transactionType }));

  const menu = (
    <Menu>
      <Menu.Item label="Create threshold rule" icon="bell" childItems={[
        <Menu.Item key="latency" label="Latency" onClick={() => open('latency')} />,
        <Menu.Item key="failedRate" label="Failed transaction rate" onClick={() => open('failedRate')} />,
      ]} />
      <Menu.Item label="Create error count rule" icon="bug" onClick={() => open('errorCount')} />
      <Menu.Item label="Create baseline deviation rule" icon="chart-line" onClick={() => open('baseline')} />
      <Menu.Divider />
      <Menu.Item label="Manage rules" icon="external-link-alt" onClick={() => locationService.push(ALERT_API.manageRules)} />
    </Menu>
  );

  return (
    <>
      <Dropdown overlay={menu} placement="bottom-end">
        <Button variant="secondary" icon="bell" fill="outline" size="md" data-testid="apm-alerts-menu">
          Alerts
        </Button>
      </Dropdown>
      {draft && (
        <RuleFlyout
          initial={draft}
          onClose={() => setDraft(undefined)}
          onSaved={() => {
            setDraft(undefined);
            onCreated?.();
          }}
        />
      )}
    </>
  );
}
