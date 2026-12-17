/**
 * Writes the APM part of the plugin settings (service groups, custom links) from the APM pages.
 * Re-reads the stored settings first so a concurrent edit of other keys is not overwritten, then
 * reloads: the plugin's jsonData reaches the pages only at load. Grafana's settings endpoint needs
 * its plugin-write permission; a user without it gets the server's error.
 */
import { config, getBackendSrv } from '@grafana/runtime';
import { lastValueFrom } from 'rxjs';
import { PLUGIN_BASE_URL } from '../constants';
import { AppJsonData } from '../types';
import { ApmSettings } from './settings';

const PLUGIN_ID = PLUGIN_BASE_URL.split('/').pop()!;
const SETTINGS_URL = `/api/plugins/${PLUGIN_ID}/settings`;

/** Merges `patch` into jsonData.apm and saves; resolves once saved (the caller reloads). */
export async function saveApmSettings(patch: Partial<ApmSettings>): Promise<void> {
  const current = await lastValueFrom(getBackendSrv().fetch<{ jsonData?: AppJsonData; enabled?: boolean; pinned?: boolean }>({ url: SETTINGS_URL }));
  const jsonData = current.data.jsonData ?? {};
  await lastValueFrom(
    getBackendSrv().fetch({
      url: SETTINGS_URL,
      method: 'POST',
      data: { enabled: current.data.enabled ?? true, pinned: current.data.pinned ?? true, jsonData: { ...jsonData, apm: { ...jsonData.apm, ...patch } } },
    })
  );
}

/**
 * True when the user may edit groups: Admins only. Groups live in the plugin settings, which Grafana lets
 * only Admins write (decision P16: Admin-only, as a team-wide setup); everyone else reads.
 */
export function canEditApmSettings(orgRole: string | undefined): boolean {
  return orgRole === 'Admin';
}

/** The signed-in user's check for editing groups. */
export function currentUserCanEditApm(): boolean {
  return canEditApmSettings((config.bootData?.user as { orgRole?: string } | undefined)?.orgRole);
}
