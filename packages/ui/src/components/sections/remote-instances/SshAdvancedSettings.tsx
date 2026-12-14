import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NumberInput } from '@/components/ui/number-input';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  SettingsSection,
  SettingsFieldRow,
  SETTINGS_SECTION_TITLE_CLASS,
  SETTINGS_WIDTH_NUMBER_CLASS,
  SETTINGS_WIDTH_SELECT_CLASS,
  SETTINGS_WIDTH_SHORT_TEXT_CLASS,
  SETTINGS_WIDTH_LONG_TEXT_CLASS,
  SETTINGS_NUMBER_STEPPER_ROW_CLASS,
  SETTINGS_DIALOG_ICON_BUTTON_CLASS,
  SETTINGS_HELPER_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { cn } from '@/lib/utils';
import { openExternalUrl } from '@/lib/url';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { type DesktopSshInstance, type DesktopSshPortForward, type DesktopSshPortForwardType } from '@/lib/desktopSsh';
import { randomPort } from './sshInstance';

const buildForwardLabel = (forward: DesktopSshPortForward): string => {
  if (forward.type === 'dynamic') {
    return `${forward.localHost || '127.0.0.1'}:${forward.localPort || 0}`;
  }
  if (forward.type === 'remote') {
    return `${forward.remoteHost || '127.0.0.1'}:${forward.remotePort || 0} -> ${forward.localHost || '127.0.0.1'}:${forward.localPort || 0}`;
  }
  return `${forward.localHost || '127.0.0.1'}:${forward.localPort || 0} -> ${forward.remoteHost || '127.0.0.1'}:${forward.remotePort || 0}`;
};

const makeForward = (): DesktopSshPortForward => {
  return {
    id: `forward-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    enabled: true,
    type: 'local',
    localHost: '127.0.0.1',
    localPort: randomPort(),
    remoteHost: '127.0.0.1',
    remotePort: 80,
  };
};

const forwardTypeDescriptionKey = (type: DesktopSshPortForwardType): I18nKey => {
  switch (type) {
    case 'remote':
      return 'settings.remoteInstances.page.forwardTypeDescription.remote';
    case 'dynamic':
      return 'settings.remoteInstances.page.forwardTypeDescription.dynamic';
    default:
      return 'settings.remoteInstances.page.forwardTypeDescription.local';
  }
};

const formatEndpoint = (host: string | undefined, port: number | undefined): string => {
  const value = (host || '').trim();
  const normalizedHost = !value || value === '127.0.0.1' || value === '::1' ? 'localhost' : value;
  return `${normalizedHost}:${port || 0}`;
};

const toBrowserHost = (host: string | undefined): string => {
  const value = (host || '').trim();
  if (!value || value === '0.0.0.0' || value === '::') {
    return '127.0.0.1';
  }
  return value;
};

interface SshAdvancedSettingsProps {
  draft: DesktopSshInstance;
  updateDraft: (updater: (current: DesktopSshInstance) => DesktopSshInstance) => void;
  advancedOpen: boolean;
  setAdvancedOpen: (value: boolean) => void;
  uiPasswordRef: React.RefObject<HTMLInputElement | null>;
  remotePortRef: React.RefObject<HTMLDivElement | null>;
}

export const SshAdvancedSettings: React.FC<SshAdvancedSettingsProps> = ({
  draft, updateDraft, advancedOpen, setAdvancedOpen, uiPasswordRef, remotePortRef,
}) => {
  const { t } = useI18n();
  const [expandedForwards, setExpandedForwards] = React.useState<Record<string, boolean>>({});
  const isManagedMode = draft.remoteOhpichamber.mode === 'managed';
  const remoteLanExposed = isManagedMode && draft.remoteOhpichamber.bindHost === '0.0.0.0';
  const uiPasswordMissing = remoteLanExposed && !draft.auth.ohpichamberPassword?.value?.trim();

  return (
    <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
      <CollapsibleTrigger className="w-auto justify-start gap-1.5">
        <span className={SETTINGS_SECTION_TITLE_CLASS}>{t('settings.remoteInstances.page.section.advanced')}</span>
        <Icon name="arrow-right-s" className={cn('h-4 w-4 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none', advancedOpen && 'rotate-90 rtl:-rotate-90')} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="pb-2 typography-micro text-muted-foreground">{t('settings.remoteInstances.page.section.advancedHint')}</p>
        <SettingsFieldRow label={t('settings.remoteInstances.page.field.connectionTimeoutSeconds')}>
          <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
            <NumberInput
              min={5}
              max={240}
              step={1}
              className={cn(SETTINGS_WIDTH_NUMBER_CLASS, 'tabular-nums')}
              value={draft.connectionTimeoutSec}
              onValueChange={(next) => {
                updateDraft((current) => ({
                  ...current,
                  connectionTimeoutSec: Number.isFinite(next) ? next : current.connectionTimeoutSec,
                }));
              }}
            />
          </div>
        </SettingsFieldRow>

        <SettingsSection
          title={t('settings.remoteInstances.page.section.remoteServer')}
          info={t('settings.remoteInstances.page.section.remoteServerDescription')}
        >
          <SettingsFieldRow
            label={t('settings.remoteInstances.page.field.preferredRemotePort')}
            info={t('settings.remoteInstances.page.field.preferredRemotePortHint')}
          >
            <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS} ref={remotePortRef}>
              <NumberInput
                min={1}
                max={65535}
                step={1}
                className={cn(SETTINGS_WIDTH_NUMBER_CLASS, 'tabular-nums')}
                value={draft.remoteOhpichamber.preferredPort}
                onValueChange={(next) => {
                  updateDraft((current) => ({
                    ...current,
                    remoteOhpichamber: {
                      ...current.remoteOhpichamber,
                      preferredPort: Number.isFinite(next) && next > 0 ? next : undefined,
                    },
                  }));
                }}
                onClear={() => {
                  updateDraft((current) => ({
                    ...current,
                    remoteOhpichamber: {
                      ...current.remoteOhpichamber,
                      preferredPort: undefined,
                    },
                  }));
                }}
                emptyLabel={t('settings.remoteInstances.page.field.auto')}
              />
            </div>
          </SettingsFieldRow>

          {isManagedMode ? (
            <SettingsFieldRow
              label={t('settings.remoteInstances.page.field.installMethod')}
              info={t('settings.remoteInstances.page.field.installMethodHint')}
            >
              <Select
                value={draft.remoteOhpichamber.installMethod}
                onValueChange={(value) =>
                  updateDraft((current) => ({
                    ...current,
                    remoteOhpichamber: {
                      ...current.remoteOhpichamber,
                      installMethod: value === 'npm' || value === 'bun' ? value : 'auto',
                    },
                  }))
                }
              >
                <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
                  <SelectValue>
                    {draft.remoteOhpichamber.installMethod === 'auto'
                      ? t('settings.remoteInstances.page.field.installMethodAuto')
                      : draft.remoteOhpichamber.installMethod}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">{t('settings.remoteInstances.page.field.installMethodAuto')}</SelectItem>
                  <SelectItem value="bun">bun</SelectItem>
                  <SelectItem value="npm">npm</SelectItem>
                </SelectContent>
              </Select>
            </SettingsFieldRow>
          ) : null}

          {isManagedMode ? (
            <div>
              <SettingsFieldRow
                label={t('settings.remoteInstances.page.field.remoteLanAccess')}
                info={t('settings.remoteInstances.page.field.remoteLanAccessHint')}
              >
                <Switch
                  checked={remoteLanExposed}
                  onCheckedChange={(checked) =>
                    updateDraft((current) => ({
                      ...current,
                      remoteOhpichamber: {
                        ...current.remoteOhpichamber,
                        bindHost: checked ? '0.0.0.0' : '127.0.0.1',
                      },
                    }))
                  }
                  aria-label={t('settings.remoteInstances.page.field.remoteLanAccess')}
                />
              </SettingsFieldRow>
              {remoteLanExposed ? (
                <p className={cn(SETTINGS_HELPER_CLASS, 'text-[var(--status-warning)]')}>
                  {t('settings.remoteInstances.page.field.remoteLanAccessWarning')}
                </p>
              ) : null}
            </div>
          ) : null}

          {isManagedMode ? (
            <SettingsFieldRow
              label={t('settings.remoteInstances.page.field.keepServerRunning')}
              info={t('settings.remoteInstances.page.field.keepServerRunningHint')}
            >
              <Switch
                checked={draft.remoteOhpichamber.keepRunning}
                onCheckedChange={(checked) =>
                  updateDraft((current) => ({
                    ...current,
                    remoteOhpichamber: {
                      ...current.remoteOhpichamber,
                      keepRunning: checked,
                    },
                  }))
                }
              />
            </SettingsFieldRow>
          ) : null}
        </SettingsSection>

        <SettingsSection
          title={t('settings.remoteInstances.page.section.mainTunnel')}
          info={t('settings.remoteInstances.page.section.mainTunnelDescription')}
        >
          <SettingsFieldRow
            label={t('settings.remoteInstances.page.field.bindHost')}
            info={t('settings.remoteInstances.page.field.bindHostHint')}
          >
            <Select
              value={draft.localForward.bindHost}
              onValueChange={(value) => {
                if (value === '0.0.0.0') {
                  const allow = window.confirm(
                    t('settings.remoteInstances.page.confirm.bindAllInterfaces'),
                  );
                  if (!allow) return;
                }
                updateDraft((current) => ({
                  ...current,
                  localForward: {
                    ...current.localForward,
                    bindHost: value === 'localhost' || value === '0.0.0.0' ? value : '127.0.0.1',
                  },
                }));
              }}
            >
              <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
                <SelectValue>
                  {draft.localForward.bindHost === 'localhost'
                    ? t('settings.remoteInstances.page.field.bindHostOption.localhost')
                    : draft.localForward.bindHost === '0.0.0.0'
                      ? t('settings.remoteInstances.page.field.bindHostOption.lan')
                      : t('settings.remoteInstances.page.field.bindHostOption.loopback')}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="127.0.0.1">{t('settings.remoteInstances.page.field.bindHostOption.loopback')}</SelectItem>
                <SelectItem value="localhost">{t('settings.remoteInstances.page.field.bindHostOption.localhost')}</SelectItem>
                <SelectItem value="0.0.0.0">{t('settings.remoteInstances.page.field.bindHostOption.lan')}</SelectItem>
              </SelectContent>
            </Select>
          </SettingsFieldRow>

          <SettingsFieldRow
            label={t('settings.remoteInstances.page.field.preferredLocalPort')}
            info={t('settings.remoteInstances.page.field.preferredLocalPortHint')}
          >
            <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
              <NumberInput
                min={1}
                max={65535}
                step={1}
                className={cn(SETTINGS_WIDTH_NUMBER_CLASS, 'tabular-nums')}
                value={draft.localForward.preferredLocalPort}
                onValueChange={(next) => {
                  updateDraft((current) => ({
                    ...current,
                    localForward: {
                      ...current.localForward,
                      preferredLocalPort: Number.isFinite(next) && next > 0 ? next : undefined,
                    },
                  }));
                }}
                onClear={() => {
                  updateDraft((current) => ({
                    ...current,
                    localForward: {
                      ...current.localForward,
                      preferredLocalPort: undefined,
                    },
                  }));
                }}
                emptyLabel={t('settings.remoteInstances.page.field.auto')}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                className={SETTINGS_DIALOG_ICON_BUTTON_CLASS}
                title={t('settings.remoteInstances.page.actions.pickRandomPort')}
                onClick={() =>
                  updateDraft((current) => ({
                    ...current,
                    localForward: {
                      ...current.localForward,
                      preferredLocalPort: randomPort(),
                    },
                  }))
                }
              >
                <Icon name="shuffle" className="h-3.5 w-3.5" />
              </Button>
            </div>
          </SettingsFieldRow>

          <div className="flex flex-col gap-1 pt-1">
            <p className="typography-micro text-muted-foreground">{t('settings.remoteInstances.page.tunnelPreview.caption')}</p>
            <p dir="ltr" className="typography-micro font-mono text-foreground/80 break-all">
              {`${draft.localForward.bindHost}:${draft.localForward.preferredLocalPort || 'auto'} → ${draft.sshParsed?.destination || draft.nickname || 'remote'}:${draft.remoteOhpichamber.preferredPort || 'auto'}`}
            </p>
          </div>
        </SettingsSection>

        <SettingsSection
          title={t('settings.remoteInstances.page.section.authentication')}
          info={t('settings.remoteInstances.page.section.authenticationDescription')}
        >
          <SettingsFieldRow
            label={t('settings.remoteInstances.page.field.sshPasswordOptional')}
            info={t('settings.remoteInstances.page.field.sshPasswordHint')}
          >
            <Input
              inputSize="compact"
              className={SETTINGS_WIDTH_SHORT_TEXT_CLASS}
              type="password"
              value={draft.auth.sshPassword?.value || ''}
              onChange={(event) =>
                updateDraft((current) => ({
                  ...current,
                  auth: {
                    ...current.auth,
                    sshPassword: {
                      enabled: event.target.value.trim().length > 0,
                      value: event.target.value,
                      store: current.auth.sshPassword?.store || 'never',
                    },
                  },
                }))
              }
              placeholder={t('settings.remoteInstances.page.field.sshPasswordPlaceholder')}
            />
          </SettingsFieldRow>

          <div>
            <SettingsFieldRow
              label={remoteLanExposed
                ? t('settings.remoteInstances.page.field.uiPasswordRequired')
                : t('settings.remoteInstances.page.field.uiPasswordOptional')}
              info={isManagedMode
                ? t('settings.remoteInstances.page.field.uiPasswordHintManaged')
                : t('settings.remoteInstances.page.field.uiPasswordHintExternal')}
            >
              <Input
                inputSize="compact"
                className={cn(SETTINGS_WIDTH_SHORT_TEXT_CLASS, uiPasswordMissing && 'border-[var(--status-error)]')}
                type="password"
                ref={uiPasswordRef}
                aria-invalid={uiPasswordMissing}
                value={draft.auth.ohpichamberPassword?.value || ''}
                onChange={(event) =>
                  updateDraft((current) => ({
                    ...current,
                    auth: {
                      ...current.auth,
                      ohpichamberPassword: {
                        enabled: event.target.value.trim().length > 0,
                        value: event.target.value,
                        store: current.auth.ohpichamberPassword?.store || 'never',
                      },
                    },
                  }))
                }
                placeholder={t('settings.remoteInstances.page.field.uiPasswordPlaceholder')}
              />
            </SettingsFieldRow>
            {uiPasswordMissing ? (
              <p className={cn(SETTINGS_HELPER_CLASS, 'text-[var(--status-error)]')}>
                {t('settings.remoteInstances.page.field.uiPasswordMissingForLan')}
              </p>
            ) : null}
          </div>
        </SettingsSection>

        <SettingsSection
          title={t('settings.remoteInstances.page.section.portForwards')}
          info={t('settings.remoteInstances.page.section.portForwardsDescription')}
        >
          {draft.portForwards.length === 0 ? (
            <p className="typography-micro text-muted-foreground">{t('settings.remoteInstances.page.empty.noExtraForwards')}</p>
          ) : null}

          {draft.portForwards.map((forward, index) => {
            const updateForward = (updater: (forward: DesktopSshPortForward) => DesktopSshPortForward) => {
              updateDraft((current) => ({
                ...current,
                portForwards: current.portForwards.map((item, itemIndex) =>
                  itemIndex === index ? updater(item) : item,
                ),
              }));
            };

            const localHint = forward.type === 'remote'
              ? t('settings.remoteInstances.page.forward.localTargetHint')
              : t('settings.remoteInstances.page.forward.localListenHint');
            const remoteHint = forward.type === 'remote'
              ? t('settings.remoteInstances.page.forward.remoteListenHint')
              : t('settings.remoteInstances.page.forward.remoteTargetHint');

            const localEndpoint = formatEndpoint(forward.localHost || 'localhost', forward.localPort);
            const remoteEndpoint = formatEndpoint(forward.remoteHost || 'localhost', forward.remotePort);
            const canOpenLocalEndpoint =
              forward.type === 'local' && typeof forward.localPort === 'number' && forward.localPort > 0;
            const localEndpointUrl = canOpenLocalEndpoint
              ? `http://${toBrowserHost(forward.localHost)}:${forward.localPort}`
              : '';

            const isForwardOpen = Boolean(expandedForwards[forward.id]);

            const typeLabel = forward.type === 'local' ? t('settings.remoteInstances.page.forwardType.local') : forward.type === 'remote' ? t('settings.remoteInstances.page.forwardType.remote') : t('settings.remoteInstances.page.forwardType.dynamic');

            return (
              <Collapsible
                key={forward.id}
                open={isForwardOpen}
                onOpenChange={(open) => {
                  setExpandedForwards((current) => ({
                    ...current,
                    [forward.id]: open,
                  }));
                }}
                className={`${index > 0 ? 'border-t border-[var(--surface-subtle)]' : ''} py-2`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-2">
                    <CollapsibleTrigger className="flex items-center gap-2 group">
                      <Icon name="arrow-right-s" className={cn('h-4 w-4 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none', isForwardOpen && 'rotate-90 rtl:-rotate-90')} />
                      <span className="typography-ui-label text-foreground truncate">{buildForwardLabel(forward)}</span>
                      <span className="typography-micro text-muted-foreground shrink-0">{typeLabel}</span>
                    </CollapsibleTrigger>
                  </div>
                  <div className="flex items-center gap-2">
                    <Switch checked={forward.enabled} onCheckedChange={(checked) => updateForward((item) => ({ ...item, enabled: checked }))} aria-label={t('settings.remoteInstances.page.actions.enableForwardAria')} />
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="!font-normal h-6 w-6 px-0 text-[var(--status-error)] hover:text-[var(--status-error)]"
                      onClick={() =>
                        updateDraft((current) => ({
                          ...current,
                          portForwards: current.portForwards.filter((item) => item.id !== forward.id),
                        }))
                      }
                    >
                      <Icon name="delete-bin" className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <CollapsibleContent className="pt-2">
                  <div>
                    <SettingsFieldRow
                      label={t('settings.remoteInstances.page.field.forwardType')}
                      info={(
                        <div className="space-y-1">
                          <p>{t('settings.remoteInstances.page.field.forwardTypeHint')}</p>
                          <p>{t(forwardTypeDescriptionKey(forward.type))}</p>
                        </div>
                      )}
                    >
                      <Select
                        value={forward.type}
                        onValueChange={(value) =>
                          updateForward((item) => ({
                            ...item,
                            type: value === 'dynamic' || value === 'remote' ? value : 'local',
                          }))
                        }
                      >
                        <SelectTrigger className={SETTINGS_WIDTH_SELECT_CLASS}>
                          <SelectValue>
                            {forward.type === 'remote'
                              ? t('settings.remoteInstances.page.forwardType.remote')
                              : forward.type === 'dynamic'
                                ? t('settings.remoteInstances.page.forwardType.dynamic')
                                : t('settings.remoteInstances.page.forwardType.local')}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="local">{t('settings.remoteInstances.page.forwardType.local')}</SelectItem>
                          <SelectItem value="remote">{t('settings.remoteInstances.page.forwardType.remote')}</SelectItem>
                          <SelectItem value="dynamic">{t('settings.remoteInstances.page.forwardType.dynamic')}</SelectItem>
                        </SelectContent>
                      </Select>
                    </SettingsFieldRow>

                    <SettingsFieldRow
                      label={forward.type === 'remote'
                        ? t('settings.remoteInstances.page.forward.localTarget')
                        : t('settings.remoteInstances.page.forward.localListen')}
                      info={localHint}
                    >
                      <div className={cn(SETTINGS_WIDTH_LONG_TEXT_CLASS, 'flex items-center gap-1.5')}>
                        <Input
                          inputSize="compact"
                          value={forward.localHost || '127.0.0.1'}
                          onChange={(event) =>
                            updateForward((item) => ({
                              ...item,
                              localHost: event.target.value,
                            }))
                          }
                          placeholder={t('settings.remoteInstances.page.field.localHostPlaceholder')}
                        />
                        <span className="text-muted-foreground">:</span>
                        <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
                          <NumberInput
                            min={1}
                            max={65535}
                            step={1}
                            className={cn(SETTINGS_WIDTH_NUMBER_CLASS, 'tabular-nums')}
                            value={forward.localPort}
                            onValueChange={(next) => {
                              updateForward((item) => ({
                                ...item,
                                localPort: Number.isFinite(next) && next > 0 ? next : undefined,
                              }));
                            }}
                            onClear={() => {
                              updateForward((item) => ({
                                ...item,
                                localPort: undefined,
                              }));
                            }}
                            emptyLabel={t('settings.remoteInstances.page.field.auto')}
                          />
                        </div>
                      </div>
                    </SettingsFieldRow>

                    {forward.type !== 'dynamic' ? (
                      <SettingsFieldRow
                        label={forward.type === 'remote'
                          ? t('settings.remoteInstances.page.forward.remoteListen')
                          : t('settings.remoteInstances.page.forward.remoteTarget')}
                        info={remoteHint}
                      >
                        <div className={cn(SETTINGS_WIDTH_LONG_TEXT_CLASS, 'flex items-center gap-1.5')}>
                          <Input
                            inputSize="compact"
                            value={forward.remoteHost || ''}
                            onChange={(event) =>
                              updateForward((item) => ({
                                ...item,
                                remoteHost: event.target.value,
                              }))
                            }
                            placeholder={t('settings.remoteInstances.page.field.remoteHostPlaceholder')}
                          />
                          <span className="text-muted-foreground">:</span>
                          <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
                            <NumberInput
                              min={1}
                              max={65535}
                              step={1}
                              className={cn(SETTINGS_WIDTH_NUMBER_CLASS, 'tabular-nums')}
                              value={forward.remotePort}
                              onValueChange={(next) => {
                                updateForward((item) => ({
                                  ...item,
                                  remotePort: Number.isFinite(next) && next > 0 ? next : undefined,
                                }));
                              }}
                              onClear={() => {
                                updateForward((item) => ({
                                  ...item,
                                  remotePort: undefined,
                                }));
                              }}
                              emptyLabel={t('settings.remoteInstances.page.field.auto')}
                            />
                          </div>
                        </div>
                      </SettingsFieldRow>
                    ) : null}

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--surface-subtle)] p-2">
                      <div className="flex flex-wrap items-center gap-1 typography-micro text-muted-foreground">
                        {forward.type === 'dynamic' ? (
                          <>
                            <Icon name="computer" className="h-3.5 w-3.5" />
                            <span className="font-mono text-foreground">{localEndpoint}</span>
                            <span>{t('settings.remoteInstances.page.preview.localSocks5')}</span>
                          </>
                        ) : forward.type === 'remote' ? (
                          <>
                            <Icon name="server" className="h-3.5 w-3.5" />
                            <span className="font-mono text-foreground">{remoteEndpoint}</span>
                            <span>{t('settings.remoteInstances.page.preview.remote')}</span>
                            <Icon name="arrow-right" className="h-3.5 w-3.5" />
                            <Icon name="computer" className="h-3.5 w-3.5" />
                            <span className="font-mono text-foreground">{localEndpoint}</span>
                            <span>{t('settings.remoteInstances.page.preview.local')}</span>
                          </>
                        ) : (
                          <>
                            <Icon name="computer" className="h-3.5 w-3.5" />
                            <span className="font-mono text-foreground">{localEndpoint}</span>
                            <span>{t('settings.remoteInstances.page.preview.local')}</span>
                            <Icon name="arrow-right" className="h-3.5 w-3.5" />
                            <Icon name="server" className="h-3.5 w-3.5" />
                            <span className="font-mono text-foreground">{remoteEndpoint}</span>
                            <span>{t('settings.remoteInstances.page.preview.remote')}</span>
                          </>
                        )}
                      </div>

                      {canOpenLocalEndpoint ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="!font-normal"
                          onClick={() => {
                            void openExternalUrl(localEndpointUrl).then((opened) => {
                              if (!opened) {
                                toast.error(t('settings.remoteInstances.page.toast.openLocalEndpointFailed'));
                              }
                            });
                          }}
                        >
                          <Icon name="external-link" className="h-3.5 w-3.5" />
                          {t('settings.remoteInstances.page.actions.openLocal')}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </CollapsibleContent>
              </Collapsible>
            );
          })}

          <Button
            type="button"
            variant="outline"
            size="xs"
            className="!font-normal mt-1"
            onClick={() => {
              const nextForward = makeForward();
              updateDraft((current) => ({
                ...current,
                portForwards: [...current.portForwards, nextForward],
              }));
              setExpandedForwards((current) => ({
                ...current,
                [nextForward.id]: true,
              }));
            }}
          >
            <Icon name="add" className="h-3.5 w-3.5" />
            {t('settings.remoteInstances.page.actions.addForward')}
          </Button>
        </SettingsSection>

      </CollapsibleContent>
    </Collapsible>
  );
};
