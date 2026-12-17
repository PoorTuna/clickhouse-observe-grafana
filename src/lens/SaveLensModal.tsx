/**
 * "Save Lens visualization" (spec LENS-SAVE-01): title, description, add to an existing / new /
 * no dashboard, and optionally to the panel library. "Save and go to dashboard" opens the result.
 *
 * Opened from a dashboard panel (Edit in Visualize, `returnTo` set): Kibana's "Save and return".
 * The dialog starts with the panel's own title / description and replaces that panel in place
 * (same id and position) on its dashboard, then goes back to it with the time range the user had
 * there. "Save as new" switches to the usual destinations.
 */
import React, { useId, useMemo, useState } from 'react';
import { css } from '@emotion/css';
import { AppEvents, GrafanaTheme2, TimeRange } from '@grafana/data';
import { getAppEvents, locationService } from '@grafana/runtime';
import {
  Alert,
  Button,
  Checkbox,
  Combobox,
  Field,
  Input,
  Modal,
  RadioButtonGroup,
  Spinner,
  Switch,
  TextArea,
  useStyles2,
} from '@grafana/ui';
import {
  appendPanelsToDashboard,
  buildNewDashboard,
  dashboardTime,
  ExportedPanel,
  replacePanelInDashboard,
} from '../data/panelExport';
import {
  createLibraryPanel,
  dashboardSaveError,
  deleteLibraryPanel,
  getDashboard,
  NO_SAVE_ACCESS,
  saveDashboard,
} from '../data/dashboards';
import {
  canCreateDashboard,
  canSaveAnywhere,
  dashboardOptions,
  folderOptions,
  folderUidOf,
  useSaveAccess,
} from '../data/saveAccess';
import { LensPanel } from './panelExport';
import { dashboardReturnPath, DashboardReturn, withEditLink } from './panelSource';

export type SaveDestination = 'existing' | 'new' | 'none';

export interface SaveLensRequest {
  panel: LensPanel;
  destination: SaveDestination;
  dashboardUid?: string;
  /** Title of a new dashboard (default: the panel title). */
  dashboardTitle?: string;
  /** Folder of a new dashboard and of the library panel (undefined = top level). */
  folderUid?: string;
  library: boolean;
  timeRange: TimeRange;
}

/** The dashboard panel being edited, as loaded when Visualize opened (Save and return). */
export interface ReturnTarget extends DashboardReturn {
  /** The dashboard JSON as loaded; its `version` is the optimistic lock for the save. */
  dashboard: Record<string, unknown>;
  folderUid?: string;
  dashboardTitle: string;
  panelTitle: string;
  panelDescription: string;
  /** The panel carries its Visualize state (it was saved from here). */
  madeInVisualize?: boolean;
  /** What was edited in Grafana since (replacing the panel loses it). */
  edits?: string[];
  /** Grafana's `meta.canSave`: the user may change this dashboard (false = view only). */
  canSave?: boolean;
}

/** Why Save and return is not possible on this dashboard (undefined when it is). */
export const returnBlockReason = (t: ReturnTarget): string | undefined =>
  t.canSave === false
    ? `You can view the dashboard "${t.dashboardTitle}" but not edit it. Use Save as new, or ask for Editor permission on it.`
    : undefined;

/**
 * Save and return: the panel replaces panel `panelId` (same id, same grid position) on the
 * dashboard as it was loaded. The save is not an overwrite: Grafana compares the loaded `version`
 * and refuses with `version-mismatch` if someone saved the dashboard in between. Returns the path
 * back to the dashboard with its time range.
 */
export async function saveAndReturn(target: ReturnTarget, panel: LensPanel): Promise<string> {
  const merged = replacePanelInDashboard(target.dashboard, target.panelId, panel as ExportedPanel);
  await saveDashboard(merged, { folderUid: target.folderUid, overwrite: false });
  return dashboardReturnPath(target);
}

/** The message for a failed Save and return. */
export function returnSaveError(e: unknown): string {
  return e instanceof Error && e.name === 'PanelNotFoundError' ? e.message : dashboardSaveError(e);
}

/**
 * Saves the panel: to the library first (when asked), then onto the dashboard — as a reference
 * to the library panel when one was created. If the dashboard save fails, the library panel just
 * created is deleted again, so a retry doesn't hit "name already exists". Returns the dashboard URL.
 */
export async function saveLens(req: SaveLensRequest): Promise<{ url?: string }> {
  const { panel, destination } = req;
  const { id, gridPos, ...model } = panel;
  const ref = req.library ? await createLibraryPanel(panel.title, model, req.folderUid) : undefined;
  if (destination === 'none') {
    return {};
  }
  const onDashboard = (ref ? { id, gridPos, title: panel.title, libraryPanel: ref } : panel) as ExportedPanel;
  try {
    if (destination === 'new') {
      const title = req.dashboardTitle?.trim() || panel.title;
      const dash = { ...buildNewDashboard([withEditLink(onDashboard, onDashboard.id)], title), time: dashboardTime(req.timeRange) };
      return { url: (await (req.folderUid ? saveDashboard(dash, { folderUid: req.folderUid }) : saveDashboard(dash))).url };
    }
    const existing = await getDashboard(req.dashboardUid as string);
    const merged = appendPanelsToDashboard(existing.dashboard, [onDashboard]);
    return { url: (await saveDashboard(merged, { folderUid: existing.meta.folderUid, overwrite: true })).url };
  } catch (e) {
    if (ref) {
      await deleteLibraryPanel(ref.uid).catch(() => undefined);
    }
    throw e;
  }
}

interface Props {
  isOpen: boolean;
  onDismiss: () => void;
  defaultTitle: string;
  /** Builds the panel with the chosen title / description. */
  buildPanel: (title: string, description: string) => LensPanel;
  timeRange: TimeRange;
  /** Opened from a dashboard panel: Save and return replaces it. */
  returnTo?: ReturnTarget;
  /** The panel was saved back: leaving for its dashboard. */
  onReturn?: () => void;
  /** Start on Save as new (the toolbar's "Save as new") instead of Save and return. */
  startAsNew?: boolean;
  /** Shown when the dialog opens (the toolbar's one-click Save and return failed). */
  initialError?: string;
  /** What replacing the original panel loses (R6-PANELS): shown with a required checkbox. */
  confirmLoss?: string[];
  /** Save as new starts on "Existing dashboard" with the panel's own dashboard. */
  preferSameDashboard?: boolean;
}

export function SaveLensModal({
  isOpen,
  onDismiss,
  defaultTitle,
  buildPanel,
  timeRange,
  returnTo,
  onReturn,
  startAsNew,
  initialError,
  confirmLoss,
  preferSameDashboard,
}: Props) {
  const styles = useStyles2(getStyles);
  const ids = useId();
  const [title, setTitle] = useState(returnTo?.panelTitle || defaultTitle);
  const [description, setDescription] = useState(returnTo?.panelDescription ?? '');
  const [picked, setDestination] = useState<SaveDestination>('new');
  const [pickedUid, setDashboardUid] = useState<string | undefined>();
  const [library, setLibrary] = useState(false);
  const [dashboardTitle, setDashboardTitle] = useState(returnTo?.panelTitle || defaultTitle);
  const [titleEdited, setTitleEdited] = useState(false);
  const [folder, setFolder] = useState<string | undefined>();
  const { access, error: accessError, retry: retryAccess } = useSaveAccess(isOpen);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [asNew, setAsNew] = useState(!returnTo || Boolean(startAsNew));
  const [understood, setUnderstood] = useState(false);

  // Reset each time the modal opens (state adjusted during render, as in AddToDashboardModal).
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      // From a dashboard panel, the dialog keeps the panel's own title (not a generated one).
      const start = returnTo?.panelTitle || defaultTitle;
      setAsNew(!returnTo || Boolean(startAsNew));
      setTitle(start);
      setDescription(returnTo?.panelDescription ?? '');
      const same = Boolean(preferSameDashboard && returnTo && startAsNew && returnTo.canSave !== false);
      setUnderstood(false);
      setDestination(same ? 'existing' : 'new');
      setDashboardUid(same ? returnTo?.uid : undefined);
      setLibrary(false);
      setDashboardTitle(start);
      setTitleEdited(false);
      setFolder(undefined);
      setError(initialError ?? '');
    }
  }

  // What the user may save to (Grafana's permissions, not the org role: a Viewer can be an editor
  // of a dashboard or folder). Unknown while loading; a failed lookup leaves the save to Grafana.
  const known = access !== undefined;
  const existingOk = !known || access.dashboards.length > 0;
  const createOk = !known || canCreateDashboard(access);
  const dashOptions = useMemo(() => (access ? dashboardOptions(access) : null), [access]);
  const folders = useMemo(() => (access ? folderOptions(access) : []), [access]);
  const folderValue = folder ?? folders[0]?.value;
  // Once the access is known, a destination the user can't use moves to one they can.
  const destination: SaveDestination = !known
    ? picked
    : picked === 'new' && !createOk
      ? existingOk ? 'existing' : 'none'
      : picked === 'existing' && !existingOk
        ? createOk ? 'new' : 'none'
        : picked;
  const dashboardUid = picked === destination && (!known || access.dashboards.some((d) => d.uid === pickedUid)) ? pickedUid : undefined;

  const toDashboard = destination !== 'none';
  const replacing = Boolean(returnTo) && !asNew;
  const needsConfirm = Boolean(confirmLoss && confirmLoss.length > 0);
  const needsFolder = destination === 'new' || library;

  // Why the primary button is disabled (shown on hover); undefined = it can save.
  const returnReason = !title.trim()
    ? 'Enter a title'
    : returnTo && returnBlockReason(returnTo)
      ? returnBlockReason(returnTo)
      : needsConfirm && !understood
        ? 'Tick "Replace the original panel anyway" first'
        : undefined;
  const saveReason = !title.trim()
    ? 'Enter a title'
    : !known && !accessError
      ? 'Checking where you can save…'
      : destination === 'new' && !createOk
        ? "You can't create dashboards in any folder"
        : destination === 'new' && !dashboardTitle.trim()
          ? 'Enter a dashboard title'
          : destination === 'existing' && !existingOk
            ? "You don't have edit permission on any dashboard"
            : destination === 'existing' && !dashboardUid
              ? 'Select a dashboard'
              : destination === 'none' && !library
                ? 'Choose a dashboard, or turn on "Add to library"'
                : library && !createOk
                  ? "You can't create library panels in any folder"
                  : needsFolder && known && !folderValue
                    ? 'Choose a folder'
                    : undefined;
  const canReturn = !saving && !returnReason;
  const canSave = !saving && !saveReason;

  const onSaveAndReturn = async () => {
    if (!returnTo) {
      return;
    }
    setSaving(true);
    setError('');
    try {
      const path = await saveAndReturn(returnTo, buildPanel(title.trim(), description));
      onDismiss();
      onReturn?.();
      locationService.push(path);
    } catch (e) {
      setError(returnSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  const onSave = async () => {
    setSaving(true);
    setError('');
    try {
      const { url } = await saveLens({
        panel: buildPanel(title.trim(), description),
        destination,
        dashboardUid,
        dashboardTitle,
        folderUid: needsFolder ? folderUidOf(folderValue) : undefined,
        library,
        timeRange,
      });
      onDismiss();
      if (url) {
        locationService.push(url);
      } else {
        getAppEvents().publish({
          type: AppEvents.alertSuccess.name,
          payload: [`Saved "${title.trim()}" to the panel library`],
        });
      }
    } catch (e) {
      setError(dashboardSaveError(e, destination === 'new' ? dashboardTitle.trim() || title.trim() : undefined));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Save Lens visualization" isOpen={isOpen} onDismiss={onDismiss}>
      {error && (
        <Alert title="Save failed" severity="error" className={styles.alert}>
          {error}
        </Alert>
      )}
      <Field label="Title" required htmlFor={`${ids}-title`}>
        <Input
          id={`${ids}-title`}
          value={title}
          onChange={(e) => {
            const v = e.currentTarget.value;
            setTitle(v);
            if (!titleEdited) {
              setDashboardTitle(v);
            }
          }}
          autoFocus
        />
      </Field>
      <Field label="Description" description="Optional" htmlFor={`${ids}-desc`}>
        <TextArea
          id={`${ids}-desc`}
          value={description}
          rows={2}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />
      </Field>
      {replacing && returnTo && (
        <Alert title="Save and return" severity="info" className={styles.alert}>
          Replaces this panel on the dashboard &quot;{returnTo.dashboardTitle}&quot; (same place and size), then goes
          back to the dashboard.
        </Alert>
      )}
      {replacing && needsConfirm && (
        <Alert title="This replaces the original panel with a different one" severity="warning" className={styles.alert}>
          <ul>
            {confirmLoss?.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          <Checkbox
            label="Replace the original panel anyway"
            value={understood}
            onChange={(e) => setUnderstood(e.currentTarget.checked)}
          />
        </Alert>
      )}
      {replacing && returnTo && returnBlockReason(returnTo) && (
        <Alert title="You can't edit this dashboard" severity="warning" className={styles.alert}>
          {returnBlockReason(returnTo)}
        </Alert>
      )}
      {!replacing && accessError && (
        <Alert title="Couldn't check where you can save" severity="warning" className={styles.alert}>
          {accessError}{' '}
          <Button size="sm" variant="secondary" fill="text" onClick={retryAccess}>
            Retry
          </Button>
        </Alert>
      )}
      {!replacing && (
        <>
      <Field
        label="Add to dashboard"
        description={known && !canSaveAnywhere(access) ? NO_SAVE_ACCESS : undefined}
      >
        <RadioButtonGroup
          value={destination}
          onChange={(v) => setDestination(v as SaveDestination)}
          disabledOptions={[...(existingOk ? [] : ['existing' as const]), ...(createOk ? [] : ['new' as const])]}
          options={[
            {
              label: 'Existing',
              value: 'existing',
              description: existingOk ? undefined : "You don't have edit permission on any dashboard",
            },
            {
              label: 'New',
              value: 'new',
              description: createOk ? undefined : "You can't create dashboards in any folder",
            },
            { label: 'None', value: 'none' },
          ]}
        />
      </Field>
      {destination === 'new' && (
        <Field label="Dashboard title" required htmlFor={`${ids}-dtitle`}>
          <Input
            id={`${ids}-dtitle`}
            value={dashboardTitle}
            onChange={(e) => {
              setDashboardTitle(e.currentTarget.value);
              setTitleEdited(true);
            }}
          />
        </Field>
      )}
      {destination === 'existing' && (
        <Field
          label="Select dashboard"
          description="Dashboards you can edit"
          required
          htmlFor={`${ids}-dash`}
        >
          {dashOptions === null ? (
            accessError ? <span /> : <Spinner size="sm" />
          ) : (
            <Combobox
              id={`${ids}-dash`}
              options={dashOptions}
              value={dashboardUid ?? null}
              onChange={(o) => setDashboardUid(o?.value)}
              placeholder="Select dashboard…"
            />
          )}
        </Field>
      )}
      <Field
        label="Add to library"
        description="Save as a library panel that other dashboards can reuse"
        htmlFor={`${ids}-lib`}
      >
        <Switch id={`${ids}-lib`} value={library} onChange={(e) => setLibrary(e.currentTarget.checked)} />
      </Field>
      {needsFolder && known && folders.length > 0 && (
        <Field
          label="Folder"
          description={destination === 'new' ? 'Where the new dashboard (and library panel) is saved' : 'Where the library panel is saved'}
          htmlFor={`${ids}-folder`}
        >
          <Combobox
            id={`${ids}-folder`}
            options={folders}
            value={folderValue ?? null}
            onChange={(o) => setFolder(o?.value)}
          />
        </Field>
      )}
        </>
      )}
      <div className={styles.actions}>
        <Button variant="secondary" onClick={onDismiss} disabled={saving}>
          Cancel
        </Button>
        {returnTo && (
          <Button variant="secondary" onClick={() => setAsNew((v) => !v)} disabled={saving}>
            {replacing ? 'Save as new' : 'Back to Save and return'}
          </Button>
        )}
        {replacing ? (
          <Button variant="primary" onClick={onSaveAndReturn} disabled={!canReturn} tooltip={saving ? undefined : returnReason}>
            {saving ? <Spinner size="sm" inline /> : 'Save and return'}
          </Button>
        ) : (
          <Button variant="primary" onClick={onSave} disabled={!canSave} tooltip={saving ? undefined : saveReason}>
            {saving ? <Spinner size="sm" inline /> : toDashboard ? 'Save and go to dashboard' : 'Save to library'}
          </Button>
        )}
      </div>
    </Modal>
  );
}

const getStyles = (theme: GrafanaTheme2) => ({
  alert: css`
    margin-bottom: ${theme.spacing(2)};
  `,
  actions: css`
    display: flex;
    justify-content: flex-end;
    gap: ${theme.spacing(1)};
    margin-top: ${theme.spacing(2)};
  `,
});
