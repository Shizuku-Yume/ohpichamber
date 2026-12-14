import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  isDesktopLocalOriginActive,
  isDesktopShell,
  restartDesktopApp,
} from '@/lib/desktop';
import { useI18n } from '@/lib/i18n';
import { readHostNetwork, type HostNetwork } from './hostNetwork';
import {
  SettingsSection,
  SettingsCheckboxRow,
  SettingsFieldRow,
  SETTINGS_SPACE_ROW_CLASS,
  SETTINGS_WIDTH_SHORT_TEXT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { saveDesktopRestartDrafts, useDesktopRestartDrafts } from './desktopRestartDrafts';

export const DesktopNetworkSettings: React.FC = () => {
  const { t } = useI18n();
  const isLocalDesktop = isDesktopShell() && isDesktopLocalOriginActive();
  const [network, setNetwork] = React.useState<HostNetwork | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [loadFailed, setLoadFailed] = React.useState(false);

  React.useEffect(() => {
    const controller = new AbortController();
    void readHostNetwork(controller.signal).then((data) => {
      if (!controller.signal.aborted) setNetwork(data);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    });
    return () => controller.abort();
  }, [attempt]);

  return (
    <SettingsSection
      title={t('settings.layout.general.network.title')}
      settingsItem="sessions.desktop-ui-password"
      contentClassName={SETTINGS_SPACE_ROW_CLASS}
    >
      {loadFailed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="typography-meta text-[var(--status-error)]">{t('settings.hostNetwork.readError')}</p>
          <Button size="xs" variant="outline" onClick={() => { setLoadFailed(false); setAttempt((n) => n + 1); }}>
            {t('settings.hostNetwork.retry')}
          </Button>
        </div>
      ) : network ? (
        <>
          <HostStatus network={network} />
          {isLocalDesktop ? <DesktopControls network={network} /> : (
            <p className="typography-meta text-muted-foreground">{t('settings.hostNetwork.remoteHelp')}</p>
          )}
        </>
      ) : <p role="status" className="typography-meta text-muted-foreground">{t('settings.hostNetwork.loading')}</p>}
    </SettingsSection>
  );
};

const HostStatus: React.FC<{ network: HostNetwork }> = ({ network }) => {
  const { t } = useI18n();
  const { active, listenHost, listenPort, uiPasswordConfigured, uiPasswordSource } = network;
  const listener = listenHost?.includes(':') ? `[${listenHost}]` : listenHost;
  const mode = active === undefined ? t('settings.hostNetwork.unknown')
    : t(active ? 'settings.hostNetwork.lan' : 'settings.hostNetwork.local');
  const password = uiPasswordConfigured === false || uiPasswordSource === 'none'
    ? t('settings.hostNetwork.noPassword')
    : uiPasswordSource === 'desktop-setting' ? t('settings.hostNetwork.desktop')
      : uiPasswordSource === 'env-or-cli' ? t('settings.hostNetwork.env')
        : uiPasswordConfigured ? t('settings.hostNetwork.configured') : t('settings.hostNetwork.unknown');

  return (
    <>
      <SettingsFieldRow label={t('settings.hostNetwork.listening')}>
        <span>{mode}</span>
        {listener && listenPort ? <code dir="ltr" className="break-all">{listener}:{listenPort}</code> : null}
      </SettingsFieldRow>
      {network.urls.length > 0 && (
        <SettingsFieldRow label={t('settings.hostNetwork.addresses')}>
          <div className="min-w-0">
            {network.urls.map((url) => <code dir="ltr" key={url} className="block break-all">{url}</code>)}
          </div>
        </SettingsFieldRow>
      )}
      <SettingsFieldRow label={t('settings.hostNetwork.password')}>
        <span>{password}</span>
      </SettingsFieldRow>
      {uiPasswordConfigured && (
        <p className="typography-meta text-muted-foreground">{t('settings.hostNetwork.paired')}</p>
      )}
    </>
  );
};

const DesktopControls: React.FC<{ network: HostNetwork }> = ({ network }) => {
  const { t } = useI18n();
  const [savedValue, setSavedValue] = React.useState(network.desktopLanAccessEnabled === true);
  const [draftValue, setDraftValue] = React.useState(savedValue);
  const [hasSavedPassword, setHasSavedPassword] = React.useState(network.hasDesktopUiPassword === true);
  const [savedPasswordChange, setSavedPasswordChange] = React.useState(false);
  const [draftPassword, setDraftPassword] = React.useState('');
  const [removePassword, setRemovePassword] = React.useState(false);
  const [isSaving, setIsSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const nextPassword = draftPassword.trim();
  const passwordDirty = nextPassword.length > 0 || removePassword;
  const isDirty = draftValue !== savedValue || passwordDirty;
  const passwordWillBeSet = nextPassword.length > 0 || (hasSavedPassword && !removePassword);
  const lanRequiresPassword = draftValue && !passwordWillBeSet;
  const lanBlockedByMissingPassword = savedValue && !network.active && !hasSavedPassword
    && network.desktopLanAccessBlockedReason === 'missing-password';
  const passwordPending = network.hasDesktopUiPassword !== undefined
    && (network.uiPasswordSource === 'desktop-setting' || network.uiPasswordSource === 'none')
    && hasSavedPassword !== (network.uiPasswordSource === 'desktop-setting');
  const needsRestart = savedPasswordChange || passwordPending || (!lanBlockedByMissingPassword
    && network.active !== undefined && savedValue !== network.active);
  const setRestartDraft = useDesktopRestartDrafts((state) => state.setDraft);
  const hasPendingRestart = useDesktopRestartDrafts((state) => Boolean(state.patches.app || state.patches.network));
  const saveDisabled = isSaving || (!hasPendingRestart && !needsRestart) || lanRequiresPassword;

  React.useEffect(() => {
    setRestartDraft('network', isDirty && !lanRequiresPassword ? {
      ...(draftValue !== savedValue ? { desktopLanAccessEnabled: draftValue } : {}),
      ...(nextPassword ? { desktopUiPassword: nextPassword } : removePassword ? { desktopUiPassword: '' } : {}),
    } : null, isDirty && lanRequiresPassword);
  }, [draftValue, isDirty, lanRequiresPassword, nextPassword, removePassword, savedValue, setRestartDraft]);
  React.useEffect(() => () => setRestartDraft('network', null, false), [setRestartDraft]);

  const handlePasswordChange = React.useCallback((value: string) => {
    setDraftPassword(value);
    if (value.trim()) {
      setRemovePassword(false);
    }
  }, []);

  const handleRemovePassword = React.useCallback(() => {
    setDraftPassword('');
    setRemovePassword(true);
    setDraftValue(false);
  }, []);

  const handleSaveAndRestart = React.useCallback(async () => {
    setIsSaving(true);
    setError(null);

    try {
      if (hasPendingRestart && !await saveDesktopRestartDrafts()) {
        throw new Error(t('settings.ohpichamber.desktopNetwork.error.saveFailed'));
      }

      setSavedValue(draftValue);
      if (passwordDirty) setSavedPasswordChange(true);
      if (nextPassword) {
        setHasSavedPassword(true);
      } else if (removePassword) {
        setHasSavedPassword(false);
      }
      setDraftPassword('');
      setRemovePassword(false);

      const restarted = await restartDesktopApp();
      if (!restarted) {
        setError(t('settings.ohpichamber.desktopNetwork.error.savedRestartFailed'));
        setIsSaving(false);
      }
    } catch {
      setError(t('settings.ohpichamber.desktopNetwork.error.saveFailed'));
      setIsSaving(false);
    }
  }, [draftValue, hasPendingRestart, nextPassword, passwordDirty, removePassword, t]);

  return (
    <>
      <SettingsFieldRow label={t(needsRestart ? 'settings.hostNetwork.pending' : 'settings.hostNetwork.saved')}>
        <span>{t(savedValue ? 'settings.hostNetwork.lan' : 'settings.hostNetwork.local')}</span>
        <span>{t(hasSavedPassword ? 'settings.hostNetwork.savedPassword' : 'settings.hostNetwork.noSavedPassword')}</span>
      </SettingsFieldRow>
      <SettingsFieldRow
        label={(
          <label htmlFor="desktop-ui-password">
            {t('settings.ohpichamber.desktopPassword.field.password')}
          </label>
        )}
        info={t('settings.hostNetwork.passwordHelp')}
      >
        <Input
          id="desktop-ui-password"
          type="password"
          autoComplete="new-password"
          inputSize="compact"
          className={SETTINGS_WIDTH_SHORT_TEXT_CLASS}
          value={draftPassword}
          onChange={(event) => handlePasswordChange(event.target.value)}
          placeholder={t(hasSavedPassword && !removePassword
            ? 'settings.ohpichamber.desktopPassword.field.passwordSetPlaceholder'
            : 'settings.hostNetwork.newPassword')}
          disabled={isSaving}
          required={draftValue && !passwordWillBeSet}
          aria-invalid={lanRequiresPassword}
        />
        {hasSavedPassword && !removePassword ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleRemovePassword}
            disabled={isSaving}
            className="shrink-0 !font-normal"
          >
            {t('settings.ohpichamber.desktopPassword.actions.removePassword')}
          </Button>
        ) : null}
      </SettingsFieldRow>

      <SettingsCheckboxRow
        settingsItem="sessions.desktop-lan-access"
        checked={draftValue}
        onChange={setDraftValue}
        disabled={isSaving}
        label={t('settings.ohpichamber.desktopNetwork.field.allowLanAccess')}
        info={t('settings.ohpichamber.desktopNetwork.field.allowLanAccessDescription')}
        description={(
          <>
            <span className="block text-[var(--status-warning)]/85">
              {t('settings.ohpichamber.desktopNetwork.field.warning')}
            </span>
            {lanRequiresPassword || lanBlockedByMissingPassword ? (
              <span className="block text-[var(--status-warning)]/85">
                {t('settings.ohpichamber.desktopNetwork.field.passwordRequiredWarning')}
              </span>
            ) : null}
          </>
        )}
        ariaLabel={t('settings.ohpichamber.desktopNetwork.field.allowLanAccessAria')}
      />

      {isDirty && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status" className="typography-meta text-muted-foreground">
            {t('settings.hostNetwork.draft')}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={isSaving}
            onClick={() => {
              setDraftValue(savedValue);
              setDraftPassword('');
              setRemovePassword(false);
              setError(null);
            }}
          >
            {t('settings.hostNetwork.discard')}
          </Button>
        </div>
      )}

      {error ? (
        <p className="typography-micro text-[var(--status-error)]">{error}</p>
      ) : null}

      <Button
        type="button"
        size="xs"
        onClick={handleSaveAndRestart}
        disabled={saveDisabled}
        className="!font-normal"
      >
        {isSaving ? t('settings.common.actions.saving')
          : t(!hasPendingRestart && needsRestart ? 'settings.hostNetwork.restart' : 'settings.ohpichamber.desktopNetwork.actions.saveAndRestart')}
      </Button>
    </>
  );
};
