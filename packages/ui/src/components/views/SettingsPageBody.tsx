import { AgentsSidebar } from '@/components/sections/agents/AgentsSidebar';
import { AgentsPage } from '@/components/sections/agents/AgentsPage';
import { WebSearchPage } from '@/components/sections/websearch/WebSearchPage';
import { ToolsPage } from '@/components/sections/tools/ToolsPage';
import { MemoryPage } from '@/components/sections/memory/MemoryPage';
import { ModelRolesPage } from '@/components/sections/model-roles/ModelRolesPage';
import { OmpSettingsPage } from '@/components/sections/ohpichamber/OmpSettingsPage';
import { BehaviorPage } from '@/components/sections/behavior/BehaviorPage';
import { CommandsSidebar } from '@/components/sections/commands/CommandsSidebar';
import { CommandsPage } from '@/components/sections/commands/CommandsPage';
import { McpPage } from '@/components/sections/mcp/McpPage';
import { PluginsPage } from '@/components/sections/plugins';
import { SkillsSidebar } from '@/components/sections/skills/SkillsSidebar';
import { SkillsPage } from '@/components/sections/skills/SkillsPage';
import { ProjectsSidebar } from '@/components/sections/projects/ProjectsSidebar';
import { ProjectsPage } from '@/components/sections/projects/ProjectsPage';
import { RemoteInstancesPage } from '@/components/sections/remote-instances/RemoteInstancesPage';
import { ProvidersPage } from '@/components/sections/providers/ProvidersPage';
import { UsageSidebar } from '@/components/sections/usage/UsageSidebar';
import { UsagePage } from '@/components/sections/usage/UsagePage';
import { MagicPromptsSidebar } from '@/components/sections/magic-prompts/MagicPromptsSidebar';
import { MagicPromptsPage } from '@/components/sections/magic-prompts/MagicPromptsPage';
import { SnippetsSidebar } from '@/components/sections/snippets/SnippetsSidebar';
import { SnippetsPage } from '@/components/sections/snippets/SnippetsPage';
import { GitPage } from '@/components/sections/git-identities/GitPage';
import { IntegrationsPage } from '@/components/sections/integrations/IntegrationsPage';
import type { OhPiChamberSection } from '@/components/sections/ohpichamber/types';
import { OhPiChamberPage } from '@/components/sections/ohpichamber/OhPiChamberPage';
import { AboutSettings } from '@/components/sections/ohpichamber/AboutSettings';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { SETTINGS_SECTION_TITLE_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import {
  getSettingsPageMeta,
  type SettingsPageSlug,
  type SettingsRuntimeContext,
} from '@/lib/settings/metadata';
import { isPageAvailable } from './useSettingsPageData';

export function SettingsPageSidebar({ slug, onItemSelect }: { slug: SettingsPageSlug; onItemSelect?: () => void }) {
  switch (slug) {
    case 'projects':
      return <ProjectsSidebar onItemSelect={onItemSelect} />;
    case 'agents':
      return <AgentsSidebar onItemSelect={onItemSelect} />;
    case 'commands':
      return <CommandsSidebar onItemSelect={onItemSelect} />;
    case 'skills.installed':
      return <SkillsSidebar onItemSelect={onItemSelect} />;
    case 'usage':
      return <UsageSidebar onItemSelect={onItemSelect} />;
    case 'magic-prompts':
      return <MagicPromptsSidebar onItemSelect={onItemSelect} />;
    case 'snippets':
      return <SnippetsSidebar onItemSelect={onItemSelect} />;
    default:
      return null;
  }
}

const ohPiChamberSectionBySlug = {
  general: 'general',
  appearance: 'visual',
  chat: 'chat',
  shortcuts: 'shortcuts',
  sessions: 'sessions',
  notifications: 'notifications',
  voice: 'voice',
  tunnel: 'tunnel',
} satisfies Partial<Record<SettingsPageSlug, OhPiChamberSection>>;

export function SettingsPageBody({ slug, runtimeCtx }: { slug: SettingsPageSlug; runtimeCtx: SettingsRuntimeContext }) {
  const { t } = useI18n();
  const meta = getSettingsPageMeta(slug);
  if (meta && !isPageAvailable(meta, runtimeCtx)) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <div className="max-w-md text-center">
          <div className={SETTINGS_SECTION_TITLE_CLASS}>{t('settings.view.unavailable.title')}</div>
          <p className="text-muted-foreground mt-1">{t('settings.view.unavailable.description')}</p>
        </div>
      </div>
    );
  }

  switch (slug) {
    case 'projects':
      return <ProjectsPage />;
    case 'remote-instances':
      return <RemoteInstancesPage />;
    case 'agents':
      return <AgentsPage />;
    case 'commands':
      return <CommandsPage />;
    case 'mcp':
      return <McpPage />;
    case 'plugins':
      return <PluginsPage />;
    case 'skills.installed':
      return <SkillsPage view="installed" />;
    case 'skills.catalog':
      return <SkillsPage view="catalog" />;
    case 'providers':
      return <ProvidersPage />;
    case 'web-search':
      return <WebSearchPage />;
    case 'omp':
      return <OmpSettingsPage />;
    case 'behavior':
      return <BehaviorPage />;
    case 'usage':
      return <UsagePage />;
    case 'about':
      return (
        <SettingsPageLayout title={t('settings.page.about.title')} showSaveStatus={false}>
          <AboutSettings />
        </SettingsPageLayout>
      );
    case 'magic-prompts':
      return <MagicPromptsPage />;
    case 'snippets':
      return <SnippetsPage />;
    case 'git':
      return <GitPage />;
    case 'integrations':
      return <IntegrationsPage />;
    case 'tools':
      return <ToolsPage />;
    case 'memory':
      return <MemoryPage />;
    case 'model-roles':
      return <ModelRolesPage />;
    case 'general':
    case 'appearance':
    case 'chat':
    case 'shortcuts':
    case 'sessions':
    case 'notifications':
    case 'voice':
    case 'tunnel': {
      const section = ohPiChamberSectionBySlug[slug] ?? 'visual';
      return <OhPiChamberPage section={section} />;
    }
    case 'home':
    default:
      return null;
  }
}
