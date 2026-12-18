import React from 'react';
import type {
  Model,
  Provider,
  ProviderAccounts as Accounts,
  ProviderAccountMutationRequest,
  ProviderAccountSelection,
  ProviderConfigurationRead,
  ProviderOAuthMethods as Methods,
} from '@ohpichamber/agent-contract';
import { canonicalClient, CanonicalApiError } from '@/api/canonicalClient';
import { useUIStore } from '@/stores/useUIStore';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useI18n } from '@/lib/i18n';
import { formatCompactNumber } from '@/lib/numberFormat';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import {
  SETTINGS_ICON_BUTTON_CLASS,
  SETTINGS_SPACE_ROW_CLASS,
  SettingsFieldRow,
  SettingsSection,
} from '@/components/sections/shared/SettingsSection';
import { SettingsInfoHint } from '@/components/sections/shared/SettingsInfoHint';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { cn } from '@/lib/utils';
import { ProviderAccounts } from './ProviderAccounts';
import { ProviderApiKeyForm } from './ProviderApiKeyForm';
import { ProviderAuthMethodsLoading } from './ProviderAuthMethodsLoading';
import { ProviderOAuthMethods } from './ProviderOAuthMethods';
import { CustomProviderForm } from './CustomProviderForm';
import {
  getProviderEnvironment,
  oauthMethodsForProvider,
  providerAccountName,
  requiresProviderAuth,
  shouldAutoOpenAuthPanel,
} from './providerAuth';
import type { CustomProviderPersistPlan, CustomProviderLogoPlan } from './custom-provider-form';
import { problemMessage } from '@/lib/problemMessage';
import { ProviderLogoImageControl } from './ProviderLogoImageControl';
import { ProviderOptionsSection } from './ProviderOptionsSection';
import { providerOptionSettingIds } from './providerOptionRows';

type Detail = { accounts: Accounts; selection: ProviderAccountSelection | null; configuration: ProviderConfigurationRead | null };

const formatTokens = (value?: number | null) => {
  if (value === undefined || value === null || Number.isNaN(value)) return null;
  if (value === 0) return '0';
  const formatted = formatCompactNumber(value);
  return formatted.endsWith('.0') ? formatted.slice(0, -2) : formatted;
};

interface ProviderDetailProps {
  workspaceId: string;
  revision: string;
  provider: Provider;
  models: Model[];
  methods: Methods | null;
  methodsFailed: boolean;
  existingIds: ReadonlySet<string>;
  busy: boolean;
  initialEdit: boolean;
  /** The card asked for the key form, so it opens on arrival. */
  initialAddKey: boolean;
  authFailureHint: string | null;
  onRefresh: () => Promise<void>;
  onSave: (plan: CustomProviderPersistPlan) => Promise<void>;
  onDeleteProvider: (providerId: string) => Promise<void>;
  onResetOverrides: (providerId: string) => Promise<void>;
  onClearAuthFailure: () => void;
  applyLogoPlan: (providerId: string, plan: CustomProviderLogoPlan) => Promise<void>;
  logoBusyId: string | null;
}

export function ProviderDetail({
  workspaceId,
  revision,
  provider,
  models,
  methods,
  methodsFailed,
  existingIds,
  busy,
  initialEdit,
  initialAddKey,
  authFailureHint,
  onRefresh,
  onSave,
  onDeleteProvider,
  onResetOverrides,
  onClearAuthFailure,
  applyLogoPlan,
  logoBusyId,
}: ProviderDetailProps) {
  const { t } = useI18n();
  const [detail, setDetail] = React.useState<Detail | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const [editing, setEditing] = React.useState(initialEdit);
  const [query, setQuery] = React.useState('');
  const [showAuthPanel, setShowAuthPanel] = React.useState(initialAddKey);
  const [authPanelDismissed, setAuthPanelDismissed] = React.useState(false);
  const [accountBusyId, setAccountBusyId] = React.useState<string | null>(null);
  const [accountError, setAccountError] = React.useState<string | null>(null);
  const [disconnectBusy, setDisconnectBusy] = React.useState(false);
  const hiddenModels = useUIStore((state) => state.hiddenModels);
  const customProviderIcon = useUIStore((state) => state.customProviderIcons[provider.providerId]);
  const customProviderLogos = useUIStore((state) => state.customProviderLogos);
  const toggleHiddenModel = useUIStore((state) => state.toggleHiddenModel);
  const hideAllModels = useUIStore((state) => state.hideAllModels);
  const showAllModels = useUIStore((state) => state.showAllModels);
  const lifetime = React.useRef({ active: true, runtime: getRuntimeKey() });
  const current = () => lifetime.current.active && lifetime.current.runtime === getRuntimeKey();

  React.useEffect(() => {
    const owner = lifetime.current;
    owner.active = true;
    owner.runtime = getRuntimeKey();
    return () => { owner.active = false; };
  }, []);

  React.useEffect(() => {
    let active = true;
    const runtime = getRuntimeKey();
    setFailed(false);
    const configuration = canonicalClient.providerConfiguration(workspaceId, provider.providerId).catch((error) => {
      if (error instanceof CanonicalApiError && error.problem.code === 'PROVIDER_UNAVAILABLE') return null;
      throw error;
    });
    void Promise.all([
      canonicalClient.providerAccounts(workspaceId, provider.providerId),
      canonicalClient.providerAccountSelection(workspaceId, provider.providerId),
      configuration,
    ]).then(([accounts, selection, config]) => {
      if (active && runtime === getRuntimeKey()) setDetail({ accounts, selection, configuration: config });
    }).catch(() => {
      if (active && runtime === getRuntimeKey()) setFailed(true);
    });
    return () => { active = false; };
  }, [workspaceId, provider.providerId, revision, retry]);

  const providerMethods = methods ? oauthMethodsForProvider(methods.methods, provider.providerId) : [];
  const accounts = detail?.accounts.accounts ?? [];
  const methodsLoading = methods === null && !methodsFailed;

  React.useEffect(() => {
    if (shouldAutoOpenAuthPanel({
      provider,
      userDismissed: authPanelDismissed,
      editingConfiguration: editing,
    })) {
      setShowAuthPanel(true);
    }
  }, [provider, authPanelDismissed, editing]);

  // A successful sign-in closes the panel before the catalog refresh lands;
  // keep it closed while the old "missing credential" snapshot is still here.
  React.useEffect(() => {
    if (provider.auth.status === 'configured' && authPanelDismissed) {
      setAuthPanelDismissed(false);
    }
  }, [provider.auth.status, authPanelDismissed]);

  const refreshAfterCredential = async () => {
    if (!current()) return;
    onClearAuthFailure();
    setShowAuthPanel(false);
    setAuthPanelDismissed(true);
    await onRefresh();
  };

  const mutateAccount = async (request: ProviderAccountMutationRequest) => {
    if (busy || disconnectBusy || accountBusyId !== null) return;
    const previousIndex = request.action === 'automatic' ? -1
      : detail?.accounts.accounts.findIndex((account) => account.credentialRef === request.credentialRef) ?? -1;
    const previous = detail?.accounts.accounts[previousIndex];
    setAccountBusyId(request.action === 'automatic' ? 'automatic' : request.credentialRef);
    setAccountError(null);
    try {
      const next = await canonicalClient.mutateProviderAccount(workspaceId, provider.providerId, request);
      const selection = await canonicalClient.providerAccountSelection(workspaceId, provider.providerId);
      if (!current()) return;
      setDetail((value) => value ? { ...value, accounts: next, selection } : value);
      if (request.action === 'automatic') {
        toast.success(t('settings.providers.accounts.selection.enabled'));
        await onRefresh();
      } else if (request.action === 'select') {
        toast.success(t('settings.providers.accounts.toast.switched', {
          account: previous ? providerAccountName(previous, previousIndex, t) : '',
        }));
        await onRefresh();
      } else if (request.action === 'remove') {
        toast.success(t('settings.providers.accounts.toast.removed'));
        onClearAuthFailure();
        await onRefresh();
      }
    } catch (error) {
      if (current()) {
        setAccountError(problemMessage(error, t(request.action === 'label'
          ? 'settings.providers.accounts.toast.renameFailed'
          : request.action === 'select' || request.action === 'automatic'
            ? 'settings.providers.accounts.toast.switchFailed'
            : 'settings.providers.accounts.toast.removeFailed')));
      }
    } finally {
      if (current()) setAccountBusyId(null);
    }
  };

  const disconnectCredentials = async () => {
    if (!detail || busy || disconnectBusy || accountBusyId !== null) return;
    setDisconnectBusy(true);
    const runtime = getRuntimeKey();
    try {
      let expectedRevision = detail.accounts.revision;
      for (const account of detail.accounts.accounts) {
        const result = await canonicalClient.deleteProviderCredential(workspaceId, provider.providerId, {
          expectedRevision,
          providerId: provider.providerId,
          credentialRef: account.credentialRef,
        });
        if (runtime !== getRuntimeKey()) return;
        expectedRevision = result.revision;
      }
      if (runtime !== getRuntimeKey()) return;
      toast.success(t('settings.providers.page.toast.providerDisconnected'));
      onClearAuthFailure();
      setShowAuthPanel(false);
      setAuthPanelDismissed(true);
      setEditing(false);
      await onRefresh();
    } catch (error) {
      if (runtime === getRuntimeKey()) {
        console.error('Failed to disconnect provider:', error);
        toast.error(problemMessage(error, t('settings.providers.page.toast.providerDisconnectFailed')));
        await onRefresh();
      }
    } finally {
      if (runtime === getRuntimeKey()) setDisconnectBusy(false);
    }
  };

  const writeApiKey = async (apiKey: string) => {
    await canonicalClient.writeProviderCredential(workspaceId, provider.providerId, {
      expectedRevision: revision,
      providerId: provider.providerId,
      credential: { method: 'api-key', apiKey },
    });
    await refreshAfterCredential();
  };

  if (failed) {
    return (
      <div className={SETTINGS_SPACE_ROW_CLASS}>
        <p role="alert" className="typography-meta text-[var(--status-error)]">
          {t('settings.providers.page.state.unableToLoadProviderList')}
        </p>
        <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
          {t('settings.providers.page.actions.tryAgain')}
        </Button>
      </div>
    );
  }
  if (!detail) {
    return <p role="status" className="typography-meta text-muted-foreground">{t('settings.providers.page.state.loading')}</p>;
  }
  const canEditConfiguration = Boolean(detail.configuration?.native || detail.configuration?.configuration);
  if (editing && detail.configuration && canEditConfiguration) {
    return (
      <CustomProviderForm
        key={`${provider.providerId}:${detail.configuration.revision}`}
        workspaceId={workspaceId}
        revision={revision}
        initial={detail.configuration}
        initialIcon={customProviderIcon ?? null}
        existingProviderIDs={existingIds}
        busy={busy || disconnectBusy}
        authFailureHint={authFailureHint}
        onCancel={() => setEditing(false)}
        onSubmit={async (plan) => {
          await onSave(plan);
          setEditing(false);
        }}
        onDisconnect={accounts.length > 0 ? () => void disconnectCredentials() : undefined}
        onDeleteProvider={!detail.configuration.native?.isBuiltIn ? async () => {
          await onDeleteProvider(provider.providerId);
          setEditing(false);
        } : undefined}
        onResetOverrides={detail.configuration.native?.isBuiltIn && detail.configuration.native?.hasNativeEntry ? async () => {
          await onResetOverrides(provider.providerId);
          setEditing(false);
        } : undefined}
      />
    );
  }

  const providerModels = models.filter((model) => model.provider === provider.providerId);
  const filteredModels = rankByQuery(providerModels, query, (model) => [model.name, model.modelId]);
  const hiddenModelIds = new Set(
    hiddenModels
      .filter((model) => model.providerID === provider.providerId)
      .map((model) => model.modelID),
  );
  const authStatusIncomplete = requiresProviderAuth(provider);
  const environment = getProviderEnvironment(provider);

  return (
    <>
      <SettingsSection
        title={t('settings.providers.accounts.title')}
        info={t('settings.providers.accounts.info')}
        divider={false}
        headerAction={(
          <div className="flex items-center gap-1">
            {canEditConfiguration ? (
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setAuthPanelDismissed(false);
                  setShowAuthPanel(false);
                  setEditing(true);
                }}
              >
                {t('settings.providers.page.actions.edit')}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                const nextOpen = !showAuthPanel;
                setShowAuthPanel(nextOpen);
                setAuthPanelDismissed(!nextOpen);
              }}
            >
              {showAuthPanel ? (
                t('settings.providers.page.actions.cancel')
              ) : (
                <>
                  <Icon name="add" className="size-3.5" />
                  {accounts.length > 0
                    ? t('settings.providers.accounts.add')
                    : environment
                      ? t('settings.providers.page.actions.addKey')
                      : t('settings.providers.page.actions.connect')}
                </>
              )}
            </Button>
          </div>
        )}
        settingsItem="providers.auth"
        contentClassName={SETTINGS_SPACE_ROW_CLASS}
      >
        {accounts.length > 0 ? (
          <ProviderAccounts
            roster={detail.accounts}
            selection={detail.selection}
            busyId={accountBusyId}
            disabled={busy || disconnectBusy}
            onMutate={(request) => { void mutateAccount(request); }}
          />
        ) : !showAuthPanel && authStatusIncomplete ? (
          <div className="flex items-center gap-1.5 py-1.5">
            <Icon name="alert" className="size-4 shrink-0 text-[var(--status-warning)]" />
            <span className="typography-ui-label text-foreground">{t('settings.providers.page.auth.incomplete')}</span>
            {provider.authMethods.includes('api-key')
              ? <SettingsInfoHint>{t('settings.providers.page.auth.incompleteHint')}</SettingsInfoHint>
              : null}
          </div>
        ) : null}

        {environment ? (
          <SettingsFieldRow label={t('settings.providers.accounts.environment')}>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <Icon name="terminal-box" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 truncate font-mono typography-ui-label text-foreground">
                {environment.variable ? `$${environment.variable}` : t('settings.providers.card.status.environment')}
              </span>
              <SettingsInfoHint>
                {environment.active
                  ? environment.variable
                    ? t('settings.providers.page.environment.using', { variable: environment.variable })
                    : t('settings.providers.page.environment.usingUnnamed')
                  : environment.variable
                    ? t('settings.providers.page.environment.overridden', { variable: environment.variable })
                    : t('settings.providers.page.environment.overriddenUnnamed')}
              </SettingsInfoHint>
            </span>
          </SettingsFieldRow>
        ) : null}

        {!showAuthPanel ? null : methodsLoading ? (
          <ProviderAuthMethodsLoading reserveApiKey={provider.authMethods.includes('api-key')} />
        ) : (
          <div className={SETTINGS_SPACE_ROW_CLASS}>
            {provider.authMethods.includes('api-key') ? (
              <ProviderApiKeyForm
                key={provider.providerId}
                writeCanonicalKey={writeApiKey}
                disabled={busy || disconnectBusy}
              />
            ) : null}
            {providerMethods.length > 0 ? (
              <ProviderOAuthMethods
                key={`${provider.providerId}:${providerMethods.map((method) => method.methodId).join(',')}`}
                workspaceId={workspaceId}
                revision={revision}
                methods={providerMethods}
                disabled={busy || disconnectBusy}
                onConnected={refreshAfterCredential}
                className="border-t border-[var(--surface-subtle)] pt-2"
              />
            ) : null}
            {methodsFailed ? (
              <p role="alert" className="typography-meta text-[var(--status-error)]">
                {t('settings.providers.page.toast.authMethodsLoadFailed')}
              </p>
            ) : null}
          </div>
        )}

        {accountError ? <p role="alert" className="typography-meta text-[var(--status-error)]">{accountError}</p> : null}
        {authFailureHint ? <p role="status" className="typography-meta text-[var(--status-warning)]">{authFailureHint}</p> : null}
      </SettingsSection>

      {providerOptionSettingIds(provider.providerId).length > 0 ? (
        <ProviderOptionsSection providerId={provider.providerId} />
      ) : null}

      {!detail?.configuration ? (
        <SettingsSection
          title={t('settings.providers.page.logo.title')}
          info={t('settings.providers.page.logo.info')}
          settingsItem="providers.logo"
        >
          <ProviderLogoImageControl
            preview={customProviderLogos[provider.providerId]
              ? <ProviderLogo providerId={provider.providerId} alt="" className="size-5" />
              : null}
            busy={logoBusyId === provider.providerId}
            onPick={(file) => void applyLogoPlan(provider.providerId, { kind: 'upload', file })}
            onRemove={() => void applyLogoPlan(provider.providerId, { kind: 'remove' })}
          />
        </SettingsSection>
      ) : null}

      {providerModels.length > 0 ? (
        <SettingsSection
          title={t('settings.providers.page.models.title')}
          titleAccessory={(
            <span className="typography-micro text-muted-foreground font-normal">({providerModels.length})</span>
          )}
          headerAction={(
            <div className="flex items-center gap-1">
              <Button
                variant="outline"
                size="xs"
                onClick={() => hideAllModels(provider.providerId, providerModels.map((model) => model.modelId))}
              >
                {t('settings.providers.page.actions.hideAll')}
              </Button>
              <Button
                variant="outline"
                size="xs"
                onClick={() => showAllModels(provider.providerId)}
              >
                {t('settings.providers.page.actions.showAll')}
              </Button>
            </div>
          )}
          settingsItem="providers.models"
        >
          <div className="relative mb-2">
            <Icon name="search" className="absolute inset-s-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('settings.providers.page.models.filterPlaceholder')}
              className="h-7 w-full ps-8"
            />
          </div>

          {filteredModels.length === 0 ? (
            <p className="py-4 text-center typography-meta text-muted-foreground">
              {t('settings.providers.page.models.noModelsMatchFilter')}
            </p>
          ) : (
            <div className="space-y-1">
              {filteredModels.map((model) => {
                const isHidden = hiddenModelIds.has(model.modelId);
                const contextTokens = formatTokens(model.contextWindow);
                const outputTokens = formatTokens(model.maxOutputTokens);
                const tokenSummary = [
                  contextTokens ? `${contextTokens} ${t('settings.providers.page.models.tokenBadge.context')}` : null,
                  outputTokens ? `${outputTokens} ${t('settings.providers.page.models.tokenBadge.output')}` : null,
                ].filter(Boolean).join(' · ');
                const capabilities: Array<{ key: string; icon: IconName; label: string }> = [];
                if (model.toolsSupported) capabilities.push({ key: 'tools', icon: 'tools', label: t('settings.providers.page.models.capability.toolCalling') });
                if (model.reasoningEffortSupported) capabilities.push({ key: 'reasoning', icon: 'brain-ai-3', label: t('settings.providers.page.models.capability.reasoning') });
                if (model.modalities.includes('image')) capabilities.push({ key: 'image', icon: 'file-image', label: t('settings.providers.page.models.capability.imageInput') });

                return (
                  <div key={model.modelId} className="py-1.5">
                    <div className={cn('flex items-center gap-3', isHidden && 'opacity-50')}>
                      <span className="min-w-0 flex-1 truncate typography-meta font-medium text-foreground">
                        {model.name}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        {tokenSummary || capabilities.length > 0 ? (
                          <SettingsInfoHint className="@xl:hidden inline-flex size-6">
                            <div className="space-y-1.5">
                              {tokenSummary ? <div className="font-medium">{tokenSummary}</div> : null}
                              {capabilities.map(({ key, icon, label }) => (
                                <div key={key} className="flex items-center gap-1.5">
                                  <Icon name={icon} className="size-3.5" />
                                  {label}
                                </div>
                              ))}
                            </div>
                          </SettingsInfoHint>
                        ) : null}
                        <div className="hidden shrink-0 items-center gap-2 @xl:flex">
                          {tokenSummary ? (
                            <span className="shrink-0 rounded bg-[var(--surface-muted)] px-1.5 py-0.5 typography-micro text-muted-foreground">
                              {tokenSummary}
                            </span>
                          ) : null}
                          {capabilities.length > 0 ? (
                            <div className="flex shrink-0 items-center gap-1">
                              {capabilities.map(({ key, icon, label }) => (
                                <span
                                  key={key}
                                  className="flex size-5 items-center justify-center rounded bg-[var(--surface-muted)] text-muted-foreground"
                                  title={label}
                                  aria-label={label}
                                >
                                  <Icon name={icon} className="size-3" />
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className={SETTINGS_ICON_BUTTON_CLASS}
                          onClick={() => toggleHiddenModel(provider.providerId, model.modelId)}
                          title={isHidden
                            ? t('settings.providers.page.models.actions.showModelInSelectors')
                            : t('settings.providers.page.models.actions.hideModelFromSelectors')}
                          aria-label={isHidden
                            ? t('settings.providers.page.models.actions.showModel')
                            : t('settings.providers.page.models.actions.hideModel')}
                        >
                          {isHidden
                            ? <Icon name="eye-off" className="size-3.5" />
                            : <Icon name="eye" className="size-3.5" />}
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SettingsSection>
      ) : null}
    </>
  );
}
