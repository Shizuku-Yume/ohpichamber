import React from 'react';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useAgentsStore } from '@/stores/useAgentsStore';
import { useCommandsStore } from '@/stores/useCommandsStore';
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useSnippetsStore } from '@/stores/useSnippetsStore';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { useSkillsCatalogStore } from '@/stores/useSkillsCatalogStore';
import { usePluginsStore } from '@/stores/usePluginsStore';
import type { SettingsPageMeta, SettingsPageSlug, SettingsRuntimeContext } from '@/lib/settings/metadata';

export function isPageAvailable(page: SettingsPageMeta, ctx: SettingsRuntimeContext): boolean {
  if (!page.isAvailable) {
    return true;
  }
  return page.isAvailable(ctx);
}

export function useSettingsPageData(settingsSlug: SettingsPageSlug, isSettingsDialogOpen: boolean, isWindowed?: boolean) {
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const settingsDirectory = useSettingsDirectory();
  const catalogReloadRevision = useConfigStore((state) => state.catalogReloadRevision);

  React.useEffect(() => {
    if (!isSettingsDialogOpen && !isWindowed) {
      return;
    }

    if (settingsSlug === 'agents') {
      void useAgentsStore.getState().loadAgents(settingsDirectory);
      return;
    }
    if (settingsSlug === 'commands') {
      void useCommandsStore.getState().loadCommands(settingsDirectory);
      return;
    }
    if (settingsSlug === 'mcp') {
      void useMcpConfigStore.getState().loadMcpConfigs({ directory: settingsDirectory });
      return;
    }
    if (settingsSlug === 'plugins') {
      void usePluginsStore.getState().loadPlugins({ directory: settingsDirectory });
      return;
    }
    if (settingsSlug === 'skills.installed' || settingsSlug === 'skills.catalog') {
      void useSkillsStore.getState().loadSkills(settingsDirectory);
      void useSkillsCatalogStore.getState().loadCatalog();
    }
    if (settingsSlug === 'snippets') {
      void useSnippetsStore.getState().loadSnippets();
    }
    // `activeProjectId` still matters: the settings directory follows the active
    // project until the user picks another one in the Settings selector.
  }, [activeProjectId, catalogReloadRevision, isSettingsDialogOpen, isWindowed, settingsDirectory, settingsSlug]);
}
