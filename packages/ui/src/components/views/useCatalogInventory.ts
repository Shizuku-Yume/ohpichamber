import React from 'react';
import { type IntegrationCatalogStatusTone } from '@/components/sections/integrations/IntegrationCatalogCard';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { selectMcpServersForDirectory, useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { getMcpServerStatus, useMcpStore, type McpServerRuntimeState } from '@/stores/useMcpStore';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { useUIStore } from '@/stores/useUIStore';
import {
  CATALOG_ENTRIES,
  catalogMcpComponent,
  type CatalogCategory,
  type CatalogComponent,
  type CatalogEntry,
  type CatalogSkillComponent,
} from '@/lib/integrations-catalog/registry';

export const CATEGORY_LABEL_KEY = {
  product: 'integrationsCatalog.category.product',
  code: 'integrationsCatalog.category.code',
  design: 'integrationsCatalog.category.design',
  cloud: 'integrationsCatalog.category.cloud',
  data: 'integrationsCatalog.category.data',
  quality: 'integrationsCatalog.category.quality',
  ai: 'integrationsCatalog.category.ai',
  other: 'integrationsCatalog.category.other',
} satisfies Record<CatalogCategory, I18nKey>;

export const statusTextClass = (tone: IntegrationCatalogStatusTone): string => {
  if (tone === 'success') return 'text-[var(--status-success-text)]';
  if (tone === 'warning') return 'text-[var(--status-warning-text)]';
  return 'text-muted-foreground';
};

/** The canonical runtime state as the page shows it. */
export const mcpStatusOf = (state: McpServerRuntimeState | undefined): 'connected' | 'failed' | 'disabled' | 'idle' => {
  const status = getMcpServerStatus(state);
  if (status === 'ready') return 'connected';
  if (status === 'unavailable') return 'failed';
  if (status === 'disabled') return 'disabled';
  return 'idle';
};

/** Sign-in is required only when the authoritative stateless probe of this server says so. */
export const mcpAuthRequired = (state: McpServerRuntimeState | undefined): boolean =>
  state?.probe?.status === 'failed' && state.probe.error.code === 'MCP_AUTH_REQUIRED';

/** An authored skill path is its folder under the scope's skills root; the catalog names it `skillDir`. */
const catalogSkillKey = (folder: string, name: string): string => `${folder}\u0000${name}`;

/** The name the Agent Service reports for a skill: SKILL.md frontmatter when it differs from the folder basename. */
export const skillReportedName = (component: CatalogSkillComponent): string => component.skillName ?? component.skillDir;

type CatalogCardStatus = { label: string; tone: IntegrationCatalogStatusTone };

export const componentKindLabelKey = (component: CatalogComponent): I18nKey => {
  if (component.kind === 'skill') return 'integrationsCatalog.status.skill';
  if (component.local) return 'integrationsCatalog.status.local';
  if (component.auth === 'token') return 'integrationsCatalog.status.token';
  if (component.auth === 'none') return 'integrationsCatalog.status.noAuth';
  return 'integrationsCatalog.status.oauth';
};

export function useCatalogInventory() {
  const { t } = useI18n();
  const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
  const setSettingsPage = useUIStore((state) => state.setSettingsPage);
  const currentDirectory = useDirectoryStore((state) => state.currentDirectory);
  const settingsDirectory = useSettingsDirectory();
  const settingsProjectPath = useUIStore((state) => state.settingsProjectPath);
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const projects = useProjectsStore((state) => state.projects);
  const hasSelectedProject = Boolean(
    settingsProjectPath
      ? projects.some((p) => p.path === settingsProjectPath)
      : activeProjectId && projects.some((p) => p.id === activeProjectId),
  );

  const mcpServers = useMcpConfigStore((state) => selectMcpServersForDirectory(state, settingsDirectory));
  const loadMcpConfigs = useMcpConfigStore((state) => state.loadMcpConfigs);
  const setSelectedMcp = useMcpConfigStore((state) => state.setSelectedMcp);
  const refreshMcpStatus = useMcpStore((state) => state.refresh);
  const mcpStatuses = useMcpStore((state) => state.getStatusForDirectory(settingsDirectory));
  const skills = useSkillsStore((state) => state.skills);
  const loadSkills = useSkillsStore((state) => state.loadSkills);

  React.useEffect(() => {
    void loadMcpConfigs({ directory: settingsDirectory });
    void loadSkills();
    void refreshMcpStatus({ directory: settingsDirectory });
  }, [loadMcpConfigs, loadSkills, refreshMcpStatus, currentDirectory, settingsDirectory]);

  const catalogSkillKeys = React.useMemo(
    () => new Set(skills.flatMap((skill) => skill.readOnly || !skill.authoredSkillId
      ? []
      : [catalogSkillKey(skill.authoredSkillId, skill.name)])),
    [skills],
  );

  const isMcpInstalled = React.useCallback((entry: CatalogEntry): boolean => {
    const server = mcpServers.find((candidate) => candidate.serverId === entry.id);
    if (!server) return false;
    if (!server.enabled) return true;
    const state = mcpStatuses[entry.id];
    return mcpStatusOf(state) === 'connected' || state?.probe?.status === 'connected' || mcpAuthRequired(state);
  }, [mcpServers, mcpStatuses]);
  const isSkillInstalled = React.useCallback((component: CatalogSkillComponent): boolean =>
    catalogSkillKeys.has(catalogSkillKey(component.skillDir, skillReportedName(component))), [catalogSkillKeys]);

  const isComponentInstalled = React.useCallback((entry: CatalogEntry, component: CatalogComponent): boolean => {
    if (component.kind === 'mcp') return isMcpInstalled(entry);
    return isSkillInstalled(component);
  }, [isMcpInstalled, isSkillInstalled]);

  const isEntryInstalled = React.useCallback((entry: CatalogEntry): boolean =>
    isComponentInstalled(entry, catalogMcpComponent(entry) ?? entry.components[0]), [isComponentInstalled]);

  const installedEntries = React.useMemo(
    () => CATALOG_ENTRIES.filter((entry) => entry.components.some((component) => isComponentInstalled(entry, component))),
    [isComponentInstalled],
  );

  const statusOf = React.useCallback((entry: CatalogEntry): CatalogCardStatus => {
    const state = mcpStatuses[entry.id];
    if (mcpAuthRequired(state)) return { label: t('integrationsCatalog.status.needsAuth'), tone: 'warning' };
    const runtime = mcpStatusOf(state);
    if (runtime === 'failed') return { label: t('integrationsCatalog.status.failed'), tone: 'warning' };
    if (isEntryInstalled(entry)) {
      const server = mcpServers.find((candidate) => candidate.serverId === entry.id);
      if (server && !server.enabled) return { label: t('integrationsCatalog.status.disabled'), tone: 'neutral' };
      return { label: t('integrationsCatalog.status.installed'), tone: 'success' };
    }
    return { label: t(componentKindLabelKey(entry.components[0])), tone: 'neutral' };
  }, [isEntryInstalled, mcpServers, mcpStatuses, t]);
  const openInSettings = React.useCallback((entry: CatalogEntry) => {
    const mcp = catalogMcpComponent(entry);
    if (mcp) {
      setSettingsPage('mcp');
      setSelectedMcp(entry.id);
    } else {
      setSettingsPage('skills.catalog');
    }
    setSettingsDialogOpen(true);
  }, [setSettingsDialogOpen, setSelectedMcp, setSettingsPage]);

  const configureComponent = React.useCallback((entry: CatalogEntry, component: CatalogComponent) => {
    if (component.kind === 'mcp') {
      setSettingsPage('mcp');
      setSelectedMcp(entry.id);
    } else {
      const reported = skillReportedName(component);
      const installed = skills.find((candidate) =>
        candidate.authoredSkillId === component.skillDir && candidate.name === reported);
      setSettingsPage(installed ? 'skills.installed' : 'skills.catalog');
      if (installed) useSkillsStore.getState().setSelectedSkill(installed.skillId);
    }
    setSettingsDialogOpen(true);
  }, [setSettingsDialogOpen, setSelectedMcp, setSettingsPage, skills]);

  return {
    currentDirectory, settingsDirectory, hasSelectedProject, skills, mcpServers, mcpStatuses,
    isMcpInstalled, isSkillInstalled, isComponentInstalled, isEntryInstalled, installedEntries,
    statusOf, configureComponent, openInSettings,
  };
}

export type CatalogInventory = ReturnType<typeof useCatalogInventory>;
