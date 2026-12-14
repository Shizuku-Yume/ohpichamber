import React from 'react';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import {
  cancelPasskeyCeremony,
  fetchPasskeyStatus,
  fetchStoredPasskeys,
  getPasskeySupportState,
  isPasskeyCeremonyAbort,
  registerCurrentDevicePasskey,
  renameStoredPasskey,
  resetAllAuth,
  revokeStoredPasskey,
  type PasskeyStatus,
  type StoredPasskey,
} from '@/lib/passkeys';
import { SettingsSection, SettingsFieldRow, SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { getCurrentIntlLocale, useI18n } from '@/lib/i18n';
import { useUIStore, type TimeFormatPreference } from '@/stores/useUIStore';

const formatTimestamp = (timestamp: number | null, neverUsedText: string, timeFormatPreference: TimeFormatPreference) => {
  if (!timestamp || !Number.isFinite(timestamp)) {
    return neverUsedText;
  }

  return new Intl.DateTimeFormat(getCurrentIntlLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: timeFormatPreference === 'auto' ? undefined : timeFormatPreference === '12h',
  }).format(timestamp);
};

export const PasskeySettings: React.FC = () => {
  const { t } = useI18n();
  const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
  const [isLoading, setIsLoading] = React.useState(true);
  const [isRegistering, setIsRegistering] = React.useState(false);
  const [revokingId, setRevokingId] = React.useState<string | null>(null);
  const [isResetting, setIsResetting] = React.useState(false);
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [isRenaming, setIsRenaming] = React.useState(false);
  const renameCancelledRef = React.useRef(false);
  const renameSubmittingRef = React.useRef(false);
  const [passkeys, setPasskeys] = React.useState<StoredPasskey[]>([]);
  const [status, setStatus] = React.useState<PasskeyStatus | null>(null);
  const [errorMessage, setErrorMessage] = React.useState('');
  const { supported } = React.useMemo(() => getPasskeySupportState(), []);
  const [loadFailed, setLoadFailed] = React.useState(false);

  const loadPasskeys = React.useCallback(async (signal?: AbortSignal) => {
    setIsLoading(true);
    setLoadFailed(false);

    try {
      const nextStatus = await fetchPasskeyStatus(signal);
      const nextPasskeys = nextStatus.enabled && supported ? await fetchStoredPasskeys(signal) : [];
      if (signal?.aborted) return;
      setStatus(nextStatus);
      setPasskeys(nextPasskeys);
    } catch {
      if (signal?.aborted) return;
      setLoadFailed(true);
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, [supported]);

  React.useEffect(() => {
    const controller = new AbortController();
    void loadPasskeys(controller.signal);
    return () => {
      controller.abort();
      cancelPasskeyCeremony();
    };
  }, [loadPasskeys]);

  const handleRegisterPasskey = React.useCallback(async () => {
    if (isRegistering) {
      cancelPasskeyCeremony();
      setIsRegistering(false);
      return;
    }

    setErrorMessage('');
    setIsRegistering(true);

    try {
      await registerCurrentDevicePasskey();
      await loadPasskeys();
      toast.success(t('settings.ohpichamber.passkeys.toast.added'));
    } catch (error) {
      if (isPasskeyCeremonyAbort(error)) {
        toast.message(t('settings.ohpichamber.passkeys.toast.setupCanceled'));
        return;
      }

      const message = error instanceof Error ? error.message : t('settings.ohpichamber.passkeys.toast.addFailed');
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setIsRegistering(false);
    }
  }, [isRegistering, loadPasskeys, t]);

  const handleRevokePasskey = React.useCallback(async (id: string) => {
    setRevokingId(id);
    setErrorMessage('');

    try {
      await revokeStoredPasskey(id);
      await loadPasskeys();
      toast.success(t('settings.ohpichamber.passkeys.toast.removed'));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('settings.ohpichamber.passkeys.toast.removeFailed');
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setRevokingId(null);
    }
  }, [loadPasskeys, t]);

  const startRenamePasskey = React.useCallback((passkey: StoredPasskey) => {
    renameCancelledRef.current = false;
    setRenameDraft(passkey.customLabel ?? '');
    setRenamingId(passkey.id);
  }, []);

  const cancelRenamePasskey = React.useCallback(() => {
    renameCancelledRef.current = true;
    setRenameDraft('');
    setRenamingId(null);
  }, []);

  const submitRenamePasskey = React.useCallback(async (passkey: StoredPasskey) => {
    if (renameCancelledRef.current) {
      renameCancelledRef.current = false;
      return;
    }
    if (renameSubmittingRef.current) {
      return;
    }
    if (renameDraft.trim() === (passkey.customLabel ?? '')) {
      setRenamingId((current) => (current === passkey.id ? null : current));
      return;
    }

    renameSubmittingRef.current = true;
    setIsRenaming(true);
    setErrorMessage('');

    try {
      const updated = await renameStoredPasskey(passkey.id, renameDraft);
      if (updated) {
        setPasskeys((current) => current.map((item) => (item.id === passkey.id ? updated : item)));
      } else {
        await loadPasskeys();
      }
      setRenamingId((current) => (current === passkey.id ? null : current));
      toast.success(t('settings.ohpichamber.passkeys.toast.renamed'));
    } catch (error) {
      const message = error instanceof Error ? error.message : t('settings.ohpichamber.passkeys.toast.renameFailed');
      setErrorMessage(message);
      toast.error(message);
    } finally {
      renameSubmittingRef.current = false;
      setIsRenaming(false);
    }
  }, [loadPasskeys, renameDraft, t]);

  const handleResetAllAuth = React.useCallback(async () => {
    setIsResetting(true);
    setErrorMessage('');

    try {
      await resetAllAuth();
      window.location.reload();
    } catch (error) {
      const message = error instanceof Error ? error.message : t('settings.ohpichamber.passkeys.toast.clearAuthFailed');
      setErrorMessage(message);
      toast.error(message);
      setIsResetting(false);
    }
  }, [t]);

  return (
    <SettingsSection title={t('settings.ohpichamber.passkeys.title')}>
      <div className={SETTINGS_SPACE_ROW_CLASS}>
        <SettingsFieldRow label={t('settings.ohpichamber.passkeys.field.currentDevice')}>
          <Button
            type="button"
            variant={isRegistering ? 'secondary' : 'outline'}
            size="xs"
            onClick={() => void handleRegisterPasskey()}
            disabled={isResetting || (!isRegistering && (isLoading || loadFailed || !supported || !status?.enabled || status.tunnelLocked))}
            className="!font-normal"
          >
            {isRegistering ? t('settings.ohpichamber.passkeys.actions.cancelSetup') : t('settings.ohpichamber.passkeys.actions.add')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void handleResetAllAuth()}
            disabled={isLoading || isRegistering || isResetting}
            className="!font-normal text-muted-foreground hover:text-foreground"
          >
            {isResetting ? t('settings.ohpichamber.passkeys.actions.signingOut') : t('settings.ohpichamber.passkeys.actions.signOutEverywhere')}
          </Button>
        </SettingsFieldRow>

        {loadFailed ? (
          <SettingsFieldRow label={t('settings.ohpichamber.passkeys.toast.loadFailed')}>
            <Button type="button" variant="outline" size="xs" onClick={() => void loadPasskeys()}>
              {t('settings.ohpichamber.passkeys.actions.retry')}
            </Button>
          </SettingsFieldRow>
        ) : status?.tunnelLocked ? (
          <p className="typography-meta text-muted-foreground">
            {t('settings.ohpichamber.passkeys.state.tunnelLocked')}
          </p>
        ) : !supported ? (
          <p className="typography-meta text-muted-foreground">
            {t('settings.ohpichamber.passkeys.state.secureContextRequired')}
          </p>
        ) : status?.enabled === false ? (
          <p className="typography-meta text-muted-foreground">
            {t('settings.ohpichamber.passkeys.state.uiPasswordRequired')}
          </p>
        ) : null}

        {isLoading ? (
          <p className="typography-meta text-muted-foreground">{t('settings.ohpichamber.passkeys.state.loading')}</p>
        ) : loadFailed || !supported || !status?.enabled || status.tunnelLocked ? null : passkeys.length === 0 ? (
          <p className="typography-meta text-muted-foreground">{t('settings.ohpichamber.passkeys.state.noneSaved')}</p>
        ) : (
          <div>
            {passkeys.map((passkey) => {
              const isEditingPasskey = renamingId === passkey.id;
              return (
                <SettingsFieldRow
                  key={passkey.id}
                  label={isEditingPasskey ? (
                    <Input
                      value={renameDraft}
                      placeholder={passkey.label}
                      inputSize="compact"
                      autoFocus
                      maxLength={120}
                      disabled={isRenaming}
                      aria-label={t('settings.ohpichamber.passkeys.actions.rename')}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onBlur={() => void submitRenamePasskey(passkey)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          event.currentTarget.blur();
                        } else if (event.key === 'Escape') {
                          event.preventDefault();
                          cancelRenamePasskey();
                        }
                      }}
                    />
                  ) : (
                    <span title={passkey.label}>{passkey.label}</span>
                  )}
                  alignEnd={false}
                  controlClassName="justify-between"
                >
                  <span className="typography-meta text-muted-foreground truncate">
                    {passkey.lastUsedAt
                      ? t('settings.ohpichamber.passkeys.item.lastUsed', {
                        time: formatTimestamp(passkey.lastUsedAt, t('settings.ohpichamber.passkeys.time.neverUsed'), timeFormatPreference),
                      })
                      : t('settings.ohpichamber.passkeys.item.added', {
                        time: formatTimestamp(passkey.createdAt, t('settings.ohpichamber.passkeys.time.neverUsed'), timeFormatPreference),
                      })}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {!isEditingPasskey && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => startRenamePasskey(passkey)}
                        disabled={isRenaming}
                        aria-label={t('settings.ohpichamber.passkeys.actions.rename')}
                        title={t('settings.ohpichamber.passkeys.actions.rename')}
                        className="!font-normal text-muted-foreground hover:text-foreground"
                      >
                        <Icon name="pencil" className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void handleRevokePasskey(passkey.id)}
                      disabled={revokingId === passkey.id}
                      className="!font-normal text-muted-foreground hover:text-foreground"
                    >
                      {revokingId === passkey.id ? t('settings.ohpichamber.passkeys.actions.removing') : t('settings.common.actions.delete')}
                    </Button>
                  </div>
                </SettingsFieldRow>
              );
            })}
          </div>
        )}
      </div>

      {errorMessage && (
        <p className="typography-meta text-[var(--status-error)]">{errorMessage}</p>
      )}
    </SettingsSection>
  );
};
