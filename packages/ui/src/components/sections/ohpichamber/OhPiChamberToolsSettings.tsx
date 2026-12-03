import * as React from 'react';

import { formatModelRef, parseModelSelector, type ProblemDetails } from '@ohpichamber/agent-contract';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { SETTINGS_SPACE_ROW_CLASS, SettingsCheckboxRow, SettingsControlGroup, SettingsNewBadge, SettingsSection } from '@/components/sections/shared/SettingsSection';
import { SettingsInfoHint } from '@/components/sections/shared/SettingsInfoHint';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { BUILTIN_BROWSER_PROVIDER, browserProviderGuests } from '@/lib/guests/browser-providers';
import { loadGuestCatalog } from '@/lib/guests/load-catalog';
import { useGuestsStore } from '@/lib/guests/store';
import { updateDesktopSettings } from '@/lib/persistence';
import { useOmpPageSettings, type UseOmpPageSettingsResult } from '@/components/sections/shared/useOmpPageSettings';
import { useUIStore } from '@/stores/useUIStore';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { applySettingsToStores, type DesktopSettings } from '@/lib/settings/registry';
import { isElectronShell } from '@/lib/desktop';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useSettingsImageModels } from '@/hooks/useSettingsModels';
import { modelRoleChange, parseRolesRecord, reportModelRoleSaveProblem, roleSelector } from '@/components/sections/shared/modelRoleSelectors';
import { ImageModelSelector } from '@/components/sections/model-roles/ImageModelSelector';
import { SETTINGS_WIDTH_SELECT_CLASS } from '@/components/sections/shared/SettingsSection';

interface ToolRowProps {
  icon: IconName;
  title: string;
  summary: string;
  ariaLabel: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  settingsItem: string;
  children?: React.ReactNode;
  reveals?: readonly string[];
  disabled?: boolean;
}

const TOOL_LIST_CLASS = 'max-w-[44rem] space-y-1';
const TOOL_OPTION_TRIGGER_CLASS = 'ms-auto w-auto min-w-0 max-w-[16rem]';

const ToolRow: React.FC<ToolRowProps> = ({ icon, title, summary, ariaLabel, checked, onChange, settingsItem, children, reveals = [], disabled = false }) => (
  <div className="py-2">
    <div data-settings-item={settingsItem} className="flex items-start gap-3">
      <Icon name={icon} className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="min-w-0 truncate typography-ui-label text-foreground">{title}</div>
          <SettingsNewBadge items={checked ? [settingsItem] : [settingsItem, ...reveals]} />
        </div>
        <p className="typography-meta text-muted-foreground">{summary}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={ariaLabel} className="mt-0.5" disabled={disabled} />
    </div>
    {children}
  </div>
);

const ToolOption: React.FC<{ settingsItem?: string; label: string; info?: string; children: React.ReactNode }> = ({ settingsItem, label, info, children }) => (
  <div {...(settingsItem ? { 'data-settings-item': settingsItem } : {})} className="mt-2 flex min-w-0 items-center gap-2 ps-7">
    <span className="truncate typography-meta text-muted-foreground">{label}</span>
    {settingsItem ? <SettingsNewBadge items={[settingsItem]} /> : null}
    {info ? <SettingsInfoHint>{info}</SettingsInfoHint> : null}
    {children}
  </div>
);

type OmpToolsContextValue = Pick<UseOmpPageSettingsResult, 'state' | 'form' | 'loading' | 'saving' | 'updateSetting' | 'updateSettings' | 'getSectionSettings'>;

/** The image generation OMP toggle and the role it draws with, owned here on General. */
const ImageToolControl: React.FC<{ omp: OmpToolsContextValue }> = ({ omp }) => {
  const { t } = useI18n();
  const directory = useSettingsDirectory();
  const imageModels = useSettingsImageModels(directory);
  const { state: ompState, form: ompForm, loading: ompLoading, saving: ompSaving } = omp;

  // The row is the `general:tools` section placement: the image switch is the
  // one setting the section holds, read through the section rather than a bare
  // form key so the placement and the drawn row cannot drift apart.
  const imageSetting = omp.getSectionSettings('tools').find((setting) => setting.id === 'generate_image.enabled');
  const enabled = (ompForm['generate_image.enabled'] ?? imageSetting?.value) !== false;
  const modelRolesValue = ompState?.settings.find((setting) => setting.id === 'modelRoles')?.value ?? ompForm.modelRoles;
  const imageRole = roleSelector(parseRolesRecord(modelRolesValue).image);
  const parsedImage = React.useMemo(() => parseModelSelector(imageRole), [imageRole]);

  const setRole = React.useCallback(async (role: string, selector: string) => {
    let observedProblem: ProblemDetails | null = null;
    const saved = await omp.updateSettings((state) => [modelRoleChange(state, role, selector)], {
      onProblem: (problem) => { observedProblem = problem; },
    });
    if (!saved) reportModelRoleSaveProblem(observedProblem, t);
  }, [t, omp]);

  return (
    <ToolRow
      icon="image"
      settingsItem="sessions.agent-image-tool"
      checked={enabled}
      onChange={(checked) => void omp.updateSetting('generate_image.enabled', checked)}
      disabled={ompLoading || !ompState}
      title={t('settings.ohpichamber.tools.name.image')}
      summary={t('settings.ohpichamber.tools.field.agentImageToolSummary')}
      ariaLabel={t('settings.ohpichamber.tools.field.agentImageToolAria')}
    >
      {enabled ? (
        <ToolOption
          label={t('settings.ohpichamber.tools.imageModel.label')}
          info={t('settings.ohpichamber.tools.imageModel.info')}
        >
          <div className="ms-auto min-w-0">
            <ImageModelSelector
              providerId={parsedImage?.providerId ?? ''}
              modelId={parsedImage?.modelId ?? ''}
              imageModels={imageModels}
              directory={directory ?? undefined}
              disabled={ompLoading || ompSaving || !ompState}
              loading={ompLoading && !ompState}
              placeholder={t('settings.omp.modelRoles.inheritFallback')}
              ariaLabel={t('settings.ohpichamber.tools.imageModel.aria')}
              className={SETTINGS_WIDTH_SELECT_CLASS}
              onChange={(providerId, modelId) => {
                const selector = providerId && modelId ? formatModelRef({ provider: providerId, modelId }) : '';
                void setRole('image', selector);
              }}
            />
          </div>
        </ToolOption>
      ) : null}
    </ToolRow>
  );
};

const MEMORY_BACKEND_LABELS: Readonly<Record<string, string>> = {
  local: 'Local',
  mnemopi: 'Mnemopi',
  hindsight: 'Hindsight',
  sharpshooter: 'Sharpshooter',
};

/**
 * The OMP memory backend as one switch. Off writes `off`; on writes the backend
 * OMP's own descriptor declares — its default when that is a real backend, else
 * the first non-`off` enum option — never a client-side guess at which engine
 * the user wanted. The Memory page remains the owner of the backend choice.
 */
const MemoryToolControl: React.FC<{ omp: OmpToolsContextValue }> = ({ omp }) => {
  const { t } = useI18n();
  const { state: ompState, form: ompForm, loading: ompLoading } = omp;

  const descriptor = ompState?.settings.find((setting) => setting.id === 'memory.backend');
  const currentBackend = typeof ompForm['memory.backend'] === 'string' ? ompForm['memory.backend'] : 'off';
  const enabled = currentBackend !== 'off';
  const enableBackend = React.useMemo(() => {
    if (typeof descriptor?.default === 'string' && descriptor.default !== 'off') return descriptor.default;
    const choices = descriptor?.enumValues ?? descriptor?.options?.map((option) => option.value) ?? [];
    return choices.find((value) => value !== 'off') ?? 'local';
  }, [descriptor]);

  const backendLabel = MEMORY_BACKEND_LABELS[currentBackend] ?? currentBackend;

  return (
    <ToolRow
      icon="brain"
      settingsItem="sessions.agent-memory-tool"
      checked={enabled}
      onChange={(checked) => void omp.updateSetting('memory.backend', checked ? enableBackend : 'off')}
      disabled={ompLoading || !ompState}
      title={t('settings.ohpichamber.tools.name.memory')}
      summary={t('settings.ohpichamber.tools.field.agentMemoryToolSummary')}
      ariaLabel={t('settings.ohpichamber.tools.field.agentMemoryToolAria')}
    >
      {enabled ? (
        <ToolOption label={`${t('settings.ohpichamber.tools.memoryBackend.label')}: ${backendLabel}`}>
          <Button
            variant="link"
            size="sm"
            className="ms-auto h-auto px-0 typography-meta text-muted-foreground"
            onClick={() => useUIStore.getState().requestSettingsJump('memory')}
          >
            {t('settings.ohpichamber.tools.memorySettings.link')}
          </Button>
        </ToolOption>
      ) : null}
    </ToolRow>
  );
};

type ToolToggleKey =
  | 'agentControlToolEnabled' | 'agentScheduleToolEnabled' | 'agentTerminalToolEnabled' | 'agentActionsToolEnabled'
  | 'agentScriptWaitsEnabled' | 'agentRenderToolEnabled' | 'agentSecretToolEnabled' | 'agentNotifyToolEnabled'
  | 'agentKnowledgeToolEnabled' | 'agentUsageToolEnabled' | 'agentWebToolEnabled' | 'agentWorkflowToolEnabled';

interface SimpleToolRowDefinition {
  readonly key: Exclude<ToolToggleKey, 'agentWebToolEnabled' | 'agentWorkflowToolEnabled'>;
  readonly settingsItem: string;
  readonly icon: IconName;
  readonly titleKey: I18nKey;
  readonly summaryKey: I18nKey;
  readonly ariaKey: I18nKey;
}

const SIMPLE_TOOL_ROWS: readonly SimpleToolRowDefinition[] = [
  { key: 'agentControlToolEnabled', settingsItem: 'sessions.agent-control-tool', icon: 'node-tree', titleKey: 'settings.ohpichamber.tools.name.control', summaryKey: 'settings.ohpichamber.tools.field.agentControlToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentControlToolAria' },
  { key: 'agentScheduleToolEnabled', settingsItem: 'sessions.agent-schedule-tool', icon: 'calendar-schedule', titleKey: 'settings.ohpichamber.tools.name.schedule', summaryKey: 'settings.ohpichamber.tools.field.agentScheduleToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentScheduleToolAria' },
  { key: 'agentTerminalToolEnabled', settingsItem: 'sessions.agent-terminal-tool', icon: 'terminal-box', titleKey: 'settings.ohpichamber.tools.field.agentTerminalTool', summaryKey: 'settings.ohpichamber.tools.field.agentTerminalToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentTerminalTool' },
  { key: 'agentActionsToolEnabled', settingsItem: 'sessions.agent-actions-tool', icon: 'play', titleKey: 'settings.ohpichamber.tools.field.agentActionsTool', summaryKey: 'settings.ohpichamber.tools.field.agentActionsToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentActionsTool' },
  { key: 'agentScriptWaitsEnabled', settingsItem: 'sessions.agent-script-waits', icon: 'code', titleKey: 'settings.ohpichamber.tools.field.agentScriptWaits', summaryKey: 'settings.ohpichamber.tools.field.agentScriptWaitsSummary', ariaKey: 'settings.ohpichamber.tools.field.agentScriptWaits' },
  { key: 'agentRenderToolEnabled', settingsItem: 'sessions.agent-render-tool', icon: 'bar-chart-box', titleKey: 'settings.ohpichamber.tools.name.render', summaryKey: 'settings.ohpichamber.tools.field.agentRenderToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentRenderToolAria' },
  { key: 'agentSecretToolEnabled', settingsItem: 'sessions.agent-secret-tool', icon: 'shield-keyhole', titleKey: 'settings.ohpichamber.tools.name.secret', summaryKey: 'settings.ohpichamber.tools.field.agentSecretToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentSecretToolAria' },
  { key: 'agentNotifyToolEnabled', settingsItem: 'sessions.agent-notify-tool', icon: 'notification-3', titleKey: 'settings.ohpichamber.tools.name.notify', summaryKey: 'settings.ohpichamber.tools.field.agentNotifyToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentNotifyToolAria' },
  { key: 'agentKnowledgeToolEnabled', settingsItem: 'sessions.agent-knowledge-tool', icon: 'sticky-note', titleKey: 'settings.ohpichamber.tools.name.knowledge', summaryKey: 'settings.ohpichamber.tools.field.agentKnowledgeToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentKnowledgeToolAria' },
  { key: 'agentUsageToolEnabled', settingsItem: 'sessions.agent-usage-tool', icon: 'bar-chart-2', titleKey: 'settings.ohpichamber.tools.name.usage', summaryKey: 'settings.ohpichamber.tools.field.agentUsageToolSummary', ariaKey: 'settings.ohpichamber.tools.field.agentUsageToolAria' },
];

const useToolToggle = (key: ToolToggleKey) => {
  const checked = useUIStore((state) => state[key]);
  const onChange = React.useCallback((enabled: boolean) => {
    const change: DesktopSettings = {};
    change[key] = enabled;
    applySettingsToStores(change);
    void updateDesktopSettings(change);
  }, [key]);
  return { checked, onChange };
};

const SimpleToolRow: React.FC<{ definition: SimpleToolRowDefinition }> = ({ definition }) => {
  const { t } = useI18n();
  const { checked, onChange } = useToolToggle(definition.key);
  return (
    <ToolRow
      icon={definition.icon}
      settingsItem={definition.settingsItem}
      checked={checked}
      onChange={onChange}
      title={t(definition.titleKey)}
      summary={t(definition.summaryKey)}
      ariaLabel={t(definition.ariaKey)}
    />
  );
};

const simpleToolRow = (key: SimpleToolRowDefinition['key']): SimpleToolRowDefinition => {
  const definition = SIMPLE_TOOL_ROWS.find((candidate) => candidate.key === key);
  if (!definition) throw new Error(`No simple tool row declared for ${key}`);
  return definition;
};

export const OhPiChamberToolsSettings: React.FC = () => {
  const { t } = useI18n();
  const omp = useOmpPageSettings('general');
  const webTool = useToolToggle('agentWebToolEnabled');
  const workflowTool = useToolToggle('agentWorkflowToolEnabled');
  const browserProvider = useUIStore((state) => state.browserProvider);
  const setBrowserProvider = useUIStore((state) => state.setBrowserProvider);
  const agentBrowserSharesLogins = useUIStore((state) => state.agentBrowserSharesLogins);
  const setAgentBrowserSharesLogins = useUIStore((state) => state.setAgentBrowserSharesLogins);
  const guests = useGuestsStore((state) => state.guests);
  const agentWorkflowAvailable = useUIStore((state) => state.agentWorkflowFeatureAvailable);

  React.useEffect(() => {
    void loadGuestCatalog();
  }, []);
  const providerGuests = React.useMemo(() => browserProviderGuests(guests), [guests]);
  const providerValue = providerGuests.some((guest) => guest.id === browserProvider)
    ? browserProvider
    : BUILTIN_BROWSER_PROVIDER;

  const handleBrowserProviderChange = React.useCallback((value: string) => {
    setBrowserProvider(value);
    void updateDesktopSettings({ browserProvider: value });
  }, [setBrowserProvider]);

  const handleAgentBrowserSharesLoginsChange = React.useCallback((enabled: boolean) => {
    setAgentBrowserSharesLogins(enabled);
    void updateDesktopSettings({ agentBrowserSharesLogins: enabled });
  }, [setAgentBrowserSharesLogins]);

  return (
    <SettingsSection title={t('settings.ohpichamber.tools.title')} contentClassName={SETTINGS_SPACE_ROW_CLASS}>
      <SettingsControlGroup title={t('settings.ohpichamber.tools.group.work')} contentClassName={TOOL_LIST_CLASS}>
        <SimpleToolRow definition={simpleToolRow('agentControlToolEnabled')} />
        {agentWorkflowAvailable ? (
          <ToolRow
            icon="flow-chart"
            settingsItem="sessions.agent-workflow-tool"
            checked={workflowTool.checked}
            onChange={workflowTool.onChange}
            title={t('settings.ohpichamber.tools.name.workflow')}
            summary={t('settings.ohpichamber.tools.field.agentWorkflowToolSummary')}
            ariaLabel={t('settings.ohpichamber.tools.field.agentWorkflowToolAria')}
          />
        ) : null}
        <SimpleToolRow definition={simpleToolRow('agentScheduleToolEnabled')} />
        <ToolRow
          icon="global"
          settingsItem="sessions.agent-web-tool"
          reveals={['sessions.browser-provider', 'sessions.agent-browser-logins']}
          checked={webTool.checked}
          onChange={webTool.onChange}
          title={t('settings.ohpichamber.tools.name.web')}
          summary={t('settings.ohpichamber.tools.field.agentWebToolSummary')}
          ariaLabel={t('settings.ohpichamber.tools.field.agentWebToolAria')}
        >
          {webTool.checked ? (
            <ToolOption
              settingsItem="sessions.browser-provider"
              label={t('settings.ohpichamber.tools.browserProvider.label')}
              info={t('settings.ohpichamber.tools.browserProvider.info')}
            >
              <Select<string>
                value={providerValue}
                onValueChange={handleBrowserProviderChange}
                disabled={providerGuests.length === 0}
              >
                <SelectTrigger
                  className={TOOL_OPTION_TRIGGER_CLASS}
                  aria-label={t('settings.ohpichamber.tools.browserProvider.aria')}
                >
                  <SelectValue>
                    {(value) => (
                      value === BUILTIN_BROWSER_PROVIDER
                        ? t('settings.ohpichamber.tools.browserProvider.option.builtin')
                        : providerGuests.find((guest) => guest.id === value)?.name ?? null
                    )}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={BUILTIN_BROWSER_PROVIDER}>
                    {t('settings.ohpichamber.tools.browserProvider.option.builtin')}
                  </SelectItem>
                  {providerGuests.map((guest) => (
                    <SelectItem key={guest.id} value={guest.id}>{guest.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </ToolOption>
          ) : null}
          {webTool.checked && isElectronShell() ? (
            <div className="ps-7">
              <SettingsCheckboxRow
                settingsItem="sessions.agent-browser-logins"
                checked={agentBrowserSharesLogins}
                onChange={handleAgentBrowserSharesLoginsChange}
                label={<span className="typography-meta text-muted-foreground">{t('settings.ohpichamber.tools.agentBrowserLogins.label')}</span>}
                ariaLabel={t('settings.ohpichamber.tools.agentBrowserLogins.label')}
                info={t('settings.ohpichamber.tools.agentBrowserLogins.info')}
              />
            </div>
          ) : null}
        </ToolRow>
        <SimpleToolRow definition={simpleToolRow('agentTerminalToolEnabled')} />
        <SimpleToolRow definition={simpleToolRow('agentActionsToolEnabled')} />
        <SimpleToolRow definition={simpleToolRow('agentScriptWaitsEnabled')} />
      </SettingsControlGroup>

      <SettingsControlGroup title={t('settings.ohpichamber.tools.group.chat')} contentClassName={TOOL_LIST_CLASS}>
        <SimpleToolRow definition={simpleToolRow('agentRenderToolEnabled')} />
        <ImageToolControl omp={omp} />
        <SimpleToolRow definition={simpleToolRow('agentSecretToolEnabled')} />
        <SimpleToolRow definition={simpleToolRow('agentNotifyToolEnabled')} />
      </SettingsControlGroup>

      <SettingsControlGroup title={t('settings.ohpichamber.tools.group.knowledge')} contentClassName={TOOL_LIST_CLASS}>
        <MemoryToolControl omp={omp} />
        <SimpleToolRow definition={simpleToolRow('agentKnowledgeToolEnabled')} />
        <SimpleToolRow definition={simpleToolRow('agentUsageToolEnabled')} />
      </SettingsControlGroup>

    </SettingsSection>
  );
};

