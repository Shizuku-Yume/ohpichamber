import React from 'react';
import { useStore } from 'zustand';
import type { Provider, ProviderOAuthMethods as Methods, ProviderMutationResult } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { createProviderSettingsStore } from '@/stores/useProviderSettingsStore';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useUIStore } from '@/stores/useUIStore';
import { getRuntimeKey, subscribeRuntimeEndpointChanged, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { updateDesktopSettings } from '@/lib/persistence';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/components/ui';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SETTINGS_SPACE_ROW_CLASS, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { SettingsBackButton } from '@/components/sections/shared/SettingsCards';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ProviderGrid } from './ProviderGrid';
import { ProviderConnectPicker } from './ProviderConnectPicker';
import { ProviderApiKeyForm } from './ProviderApiKeyForm';
import { ProviderAuthMethodsLoading } from './ProviderAuthMethodsLoading';
import { ProviderOAuthMethods } from './ProviderOAuthMethods';
import { CustomProviderForm } from './CustomProviderForm';
import { listConnectableProviders, listProvidersAcceptingKey } from './connectableProviders';
import { oauthMethodsForProvider } from './providerAuth';
import { CUSTOM_PROVIDER_ID, type CustomProviderPersistPlan } from './custom-provider-form';
import { removeProviderLogo, uploadProviderLogo } from '@/lib/customProviderLogos';
import type { CustomProviderLogoPlan } from './custom-provider-form';
import { providerOptionSettingIds } from './providerOptionRows';
import { ProviderDetail } from './ProviderDetail';

const ADD_PROVIDER_ID = '__add_provider__';

export const ProvidersPage: React.FC = () => {
  const { t } = useI18n();
  const directory = useSettingsDirectory();
  const [store] = React.useState(() => createProviderSettingsStore());
  const state = useStore(store);
  const [selected, setSelected] = React.useState('');
  const [candidate, setCandidate] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [partialProvider, setPartialProvider] = React.useState<string | null>(null);
  /** Set when a grid card asked for its key form, so the detail opens on it. */
  const [addKeyFor, setAddKeyFor] = React.useState<string | null>(null);
  const [methods, setMethods] = React.useState<Methods | null>(null);
  const [methodsFailed, setMethodsFailed] = React.useState(false);
  const connectRequested = useUIStore((value) => value.settingsProvidersConnectRequested);
  const openRequested = useUIStore((value) => value.settingsProvidersOpenRequested);

  const current = state.directory === directory && state.runtimeKey === getRuntimeKey();

  React.useEffect(() => {
    store.getState().reset();
    setSelected('');
    setCandidate('');
    setPartialProvider(null);
    setAddKeyFor(null);
    setMethods(null);
    setMethodsFailed(false);
    if (directory) void store.getState().load(directory);
    const before = subscribeRuntimeEndpointWillChange(() => {
      store.getState().reset();
      setSelected('');
      setCandidate('');
      setPartialProvider(null);
      setAddKeyFor(null);
      setMethods(null);
      setMethodsFailed(false);
      setBusy(false);
    });
    const after = subscribeRuntimeEndpointChanged(() => {
      if (directory) void store.getState().load(directory);
    });
    return () => {
      before();
      after();
      store.getState().reset();
    };
  }, [directory, store]);

  React.useEffect(() => {
    if (!connectRequested) return;
    if (current) {
      setCandidate('');
      setSelected(ADD_PROVIDER_ID);
      useUIStore.getState().setSettingsProvidersConnectRequested(false);
    }
  }, [connectRequested, current]);

  React.useEffect(() => {
    if (!openRequested || !current) return;
    setCandidate('');
    setSelected(openRequested);
    useUIStore.getState().setSettingsProvidersOpenRequested(null);
  }, [openRequested, current]);

  React.useEffect(() => {
    if (!state.workspaceId || !current) {
      setMethods(null);
      return;
    }
    let active = true;
    const runtime = getRuntimeKey();
    const workspaceId = state.workspaceId;
    canonicalClient.providerOAuthMethods(workspaceId)
      .then((next) => {
        if (!active || runtime !== getRuntimeKey()) return;
        setMethods(next);
        setMethodsFailed(false);
      })
      .catch((error) => {
        if (!active || runtime !== getRuntimeKey()) return;
        console.error('Failed to load provider OAuth methods:', error);
        setMethodsFailed(true);
        toast.error(t('settings.providers.page.toast.authMethodsLoadFailed'));
      });
    return () => { active = false; };
  }, [state.workspaceId, state.runtimeKey, current, t]);

  const rawProviders = state.providers?.providers;
  const rawModels = state.models?.models;
  const providers = rawProviders ?? [];
  const models = rawModels ?? [];
  const connectedProviders = React.useMemo(() => {
    const list = rawProviders ?? [];
    const executableProviders = new Set((rawModels ?? []).map((m) => m.provider));
    return list.filter(
      (p) => p.auth.status === 'configured' || executableProviders.has(p.providerId),
    );
  }, [rawProviders, rawModels]);
  const provider = providers.find((entry) => entry.providerId === selected);
  const existingIds = new Set(providers.map((entry) => entry.providerId));
  const connectable = state.providers ? listConnectableProviders(providers) : null;
  const keyProviders = new Set(listProvidersAcceptingKey(providers).map((entry) => entry.id));
  const connectListFailed = !state.providers && Boolean(state.error);

  const backToGrid = () => {
    setCandidate('');
    setSelected('');
    setPartialProvider(null);
    setAddKeyFor(null);
  };

  const openProvider = (providerId: string) => {
    setAddKeyFor(null);
    if (providers.some((entry) => entry.providerId === providerId)) {
      setCandidate('');
      setSelected(providerId);
      return;
    }
    setCandidate(providerId);
    setSelected(ADD_PROVIDER_ID);
  };

  const requestProviderKey = (providerId: string) => {
    setAddKeyFor(providerId);
    setCandidate('');
    setSelected(providerId);
  };

  const saveCustomProvider = async (plan: CustomProviderPersistPlan) => {
    if (!state.workspaceId || !current || busy) throw new Error('Provider settings are not writable');
    const workspaceId = state.workspaceId;
    const runtime = getRuntimeKey();
    const providerId = plan.providerId;
    setBusy(true);
    try {
      let result: ProviderMutationResult;
      try {
        result = await canonicalClient.configureProvider(workspaceId, providerId, plan.request);
      } catch (error) {
        toast.error(error instanceof Error && error.message
          ? error.message
          : t('settings.providers.page.toast.customProviderSaveFailed'));
        throw error;
      }
      if (runtime !== getRuntimeKey() || store.getState().workspaceId !== workspaceId) return;

      let keyFailed = false;
      if (plan.apiKey) {
        try {
          await canonicalClient.writeProviderCredential(workspaceId, result.providerId, {
            expectedRevision: result.revision,
            providerId: result.providerId,
            credential: { method: 'api-key', apiKey: plan.apiKey },
          });
        } catch {
          keyFailed = true;
        }
      }

      const previousIcon = useUIStore.getState().customProviderIcons[result.providerId];
      if (previousIcon !== (plan.icon ?? undefined)) {
        try {
          const nextIcons = { ...useUIStore.getState().customProviderIcons };
          if (plan.icon) nextIcons[result.providerId] = plan.icon;
          else delete nextIcons[result.providerId];
          await updateDesktopSettings({ customProviderIcons: nextIcons });
          useUIStore.getState().setCustomProviderIcon(result.providerId, plan.icon);
        } catch (error) {
          // The provider and its credential are already saved; the icon is cosmetic.
          console.warn('[providers] could not save the provider icon:', error);
        }
      }
      await applyLogoPlan(result.providerId, plan.logo);

      if (runtime !== getRuntimeKey() || store.getState().workspaceId !== workspaceId) return;
      setPartialProvider(keyFailed ? result.providerId : null);
      setCandidate('');
      await store.getState().refresh();
      if (runtime !== getRuntimeKey() || store.getState().workspaceId !== workspaceId) return;
      setSelected(result.providerId);
      if (keyFailed) toast.error(t('settings.providers.page.custom.authFailure.keyAfterConfig'));
      else toast.success(t('settings.providers.page.toast.customProviderSaved', { provider: plan.providerName }));
    } finally {
      if (runtime === getRuntimeKey()) setBusy(false);
    }
  };

  const deleteCustomProvider = async (providerId: string) => {
    if (!state.workspaceId || !current || busy) throw new Error('Provider settings are not writable');
    const workspaceId = state.workspaceId;
    const runtime = getRuntimeKey();
    const expectedRevision = state.providers?.revision ?? '0';
    setBusy(true);
    try {
      await canonicalClient.deleteProvider(workspaceId, providerId, {
        expectedRevision,
        providerId,
      });
      if (runtime !== getRuntimeKey() || store.getState().workspaceId !== workspaceId) return;
      setPartialProvider(null);
      setCandidate('');
      setSelected('');
      await store.getState().refresh();
    } finally {
      if (runtime === getRuntimeKey()) setBusy(false);
    }
  };

  const resetBuiltInOverrides = async (providerId: string) => {
    if (!state.workspaceId || !current || busy) throw new Error('Provider settings are not writable');
    const workspaceId = state.workspaceId;
    const runtime = getRuntimeKey();
    const expectedRevision = state.providers?.revision ?? '0';
    setBusy(true);
    try {
      await canonicalClient.configureProvider(workspaceId, providerId, {
        expectedRevision,
        native: {
          providerId,
          baseUrl: null,
          api: null,
          configApiKey: null,
          auth: null,
          authHeader: null,
          headers: {},
          compat: null,
          disableStrictTools: null,
          transport: null,
          guardrailIdentifier: null,
          guardrailVersion: null,
          guardrailTrace: null,
          requestMetadata: null,
          discovery: null,
          remoteCompaction: null,
          models: [],
          modelOverrides: {},
        },
      });
      if (runtime !== getRuntimeKey() || store.getState().workspaceId !== workspaceId) return;
      await store.getState().refresh();
    } finally {
      if (runtime === getRuntimeKey()) setBusy(false);
    }
  };

  const [logoBusyId, setLogoBusyId] = React.useState<string | null>(null);
  const applyLogoPlan = async (providerId: string, logoPlan: CustomProviderLogoPlan) => {
    if (logoPlan.kind === 'keep') return;
    if (logoPlan.kind === 'remove' && !useUIStore.getState().customProviderLogos[providerId]) return;
    setLogoBusyId(providerId);
    try {
      if (logoPlan.kind === 'upload') {
        useUIStore.getState().setCustomProviderLogo(providerId, await uploadProviderLogo(providerId, logoPlan.file));
      } else {
        await removeProviderLogo(providerId);
        useUIStore.getState().setCustomProviderLogo(providerId, null);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      toast.error(logoPlan.kind === 'upload'
        ? t('settings.providers.page.logo.toast.uploadFailed', { reason })
        : t('settings.providers.page.logo.toast.removeFailed', { reason }));
    } finally {
      setLogoBusyId(null);
    }
  };

  const markAuthWriteSucceeded = async (providerId: string) => {
    const runtime = getRuntimeKey();
    const workspaceId = store.getState().workspaceId;
    setPartialProvider(null);
    setCandidate('');
    await store.getState().refresh();
    if (runtime !== getRuntimeKey() || store.getState().workspaceId !== workspaceId) return;
    setSelected(providerId);
  };

  const writeCandidateKey = async (apiKey: string) => {
    if (!state.workspaceId || !state.providers || !current) throw new Error('Provider settings are not writable');
    await canonicalClient.writeProviderCredential(state.workspaceId, candidate, {
      expectedRevision: state.providers.revision,
      providerId: candidate,
      credential: { method: 'api-key', apiKey },
    });
    await markAuthWriteSucceeded(candidate);
  };

  if (!directory) {
    return (
      <SettingsPageLayout title={t('settings.page.providers.title')} showSaveStatus={false}>
        <p role="alert" className="typography-meta text-muted-foreground">{t('common.unavailable')}</p>
      </SettingsPageLayout>
    );
  }

  if (!current || (state.loading && !state.providers)) {
    return (
      <SettingsPageLayout title={t('settings.page.providers.title')} showSaveStatus={false}>
        <p role="status" className="typography-meta text-muted-foreground">{t('settings.providers.page.state.loading')}</p>
      </SettingsPageLayout>
    );
  }

  if (selected === ADD_PROVIDER_ID) {
    const backButton = <SettingsBackButton label={t('settings.providers.page.back')} onClick={backToGrid} />;
    if (!candidate) {
      return (
        <SettingsPageLayout
          title={t('settings.providers.page.connect.title')}
          titleLeading={backButton}
          showSaveStatus={false}
        >
          <ProviderConnectPicker
            providers={connectable}
            loadFailed={connectListFailed}
            onSelect={setCandidate}
            onSelectCustom={() => setCandidate(CUSTOM_PROVIDER_ID)}
          />
        </SettingsPageLayout>
      );
    }

    const isCustomCreate = candidate === CUSTOM_PROVIDER_ID;
    const candidateBackButton = (
      <SettingsBackButton
        label={t('settings.providers.page.back')}
        onClick={() => setCandidate('')}
      />
    );
    const candidateProvider = providers.find((entry) => entry.providerId === candidate);
    const candidateName = candidateProvider?.name ?? candidate;
    const candidateSupportsApiKey = candidateProvider?.authMethods.includes('api-key') ?? true;

    return (
      <SettingsPageLayout
        title={isCustomCreate ? t('settings.providers.page.connect.title') : candidateName}
        titleLeading={isCustomCreate ? candidateBackButton : (
          <span className="flex items-center gap-2">
            {candidateBackButton}
            <ProviderLogo providerId={candidate} className="size-5 shrink-0" />
          </span>
        )}
        showSaveStatus={false}
      >
        {isCustomCreate ? (
          <CustomProviderForm
            workspaceId={state.workspaceId ?? ''}
            revision={state.providers?.revision ?? '0'}
            existingProviderIDs={existingIds}
            busy={busy}
            onCancel={() => {
              setCandidate('');
              setPartialProvider(null);
            }}
            onSubmit={saveCustomProvider}
          />
        ) : (
          <SettingsSection
            title={t('settings.providers.page.auth.title')}
            divider={false}
            settingsItem="providers.auth"
            contentClassName={SETTINGS_SPACE_ROW_CLASS}
          >
            {methods === null && !methodsFailed ? (
              <ProviderAuthMethodsLoading reserveApiKey={candidateSupportsApiKey} />
            ) : (
              <>
                {candidateSupportsApiKey ? (
                  <ProviderApiKeyForm
                    key={candidate}
                    writeCanonicalKey={writeCandidateKey}
                    disabled={busy}
                  />
                ) : null}
                {methods ? (
                  <ProviderOAuthMethods
                    key={candidate}
                    workspaceId={state.workspaceId ?? ''}
                    revision={state.providers?.revision ?? '0'}
                    methods={oauthMethodsForProvider(methods.methods, candidate)}
                    disabled={busy}
                    onConnected={() => markAuthWriteSucceeded(candidate)}
                    className="border-t border-[var(--surface-subtle)] pt-2"
                  />
                ) : null}
                {methodsFailed ? (
                  <p role="alert" className="typography-meta text-[var(--status-error)]">
                    {t('settings.providers.page.toast.authMethodsLoadFailed')}
                  </p>
                ) : null}
              </>
            )}
          </SettingsSection>
        )}
      </SettingsPageLayout>
    );
  }

  if (provider) {
    return (
      <SettingsPageLayout
        title={provider.name || provider.providerId}
        titleLeading={(
          <span className="flex items-center gap-2">
            <SettingsBackButton label={t('settings.providers.page.back')} onClick={backToGrid} />
            <ProviderLogo providerId={provider.providerId} className="size-5 shrink-0" />
          </span>
        )}
        description={(
          <span className="typography-settings-description text-muted-foreground">
            <span className="font-mono">{provider.providerId}</span>
          </span>
        )}
        showSaveStatus={providerOptionSettingIds(provider.providerId).length > 0}
      >
        <ProviderDetail
          key={`${state.runtimeKey}:${state.workspaceId}:${provider.providerId}`}
          workspaceId={state.workspaceId ?? ''}
          revision={state.providers?.revision ?? '0'}
          provider={provider}
          models={models}
          methods={methods}
          methodsFailed={methodsFailed}
          existingIds={existingIds}
          busy={busy}
          initialEdit={partialProvider === provider.providerId}
          initialAddKey={addKeyFor === provider.providerId}
          authFailureHint={partialProvider === provider.providerId
            ? t('settings.providers.page.custom.authFailure.keyAfterConfig')
            : null}
          onRefresh={state.refresh}
          onSave={saveCustomProvider}
          onDeleteProvider={deleteCustomProvider}
          onResetOverrides={resetBuiltInOverrides}
          onClearAuthFailure={() => setPartialProvider(null)}
          applyLogoPlan={applyLogoPlan}
          logoBusyId={logoBusyId}
        />
      </SettingsPageLayout>
    );
  }

  return (
    <ProviderGrid
      providers={connectedProviders}
      models={models}
      keyProviders={keyProviders}
      onSelect={openProvider}
      onConnect={() => setSelected(ADD_PROVIDER_ID)}
      onAddKey={requestProviderKey}
      loadFailed={connectListFailed}
      onRetry={() => { void state.refresh(); }}
    />
  );
};
