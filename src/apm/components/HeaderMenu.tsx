/**
 * Header kebab of the global APM pages (APM-GLOBAL-02): Settings, which opens the plugin's
 * Configuration page where the APM data views and options live. Kibana's Storage explorer entry is
 * not offered (decided out of scope).
 */
import React from 'react';
import { locationService } from '@grafana/runtime';
import { Dropdown, IconButton, Menu } from '@grafana/ui';

const SETTINGS_PATH = '/plugins/poortuna-clickhouse-observe-app';

export function HeaderMenu() {
  const menu = (
    <Menu>
      <Menu.Item
        label="Settings"
        icon="cog"
        onClick={() => locationService.push(SETTINGS_PATH)}
        data-testid="apm-header-settings"
      />
    </Menu>
  );
  return (
    <Dropdown overlay={menu} placement="bottom-end">
      <IconButton name="ellipsis-v" aria-label="More actions" data-testid="apm-header-menu" />
    </Dropdown>
  );
}
