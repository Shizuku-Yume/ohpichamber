import React from 'react';
import { useUIStore } from '@/stores/useUIStore';
import { useAgentsStore } from '@/stores/useAgentsStore';
import { useCommandsStore } from '@/stores/useCommandsStore';
import { createMcpDraft, useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useSnippetsStore } from '@/stores/useSnippetsStore';
import { projectSettingsTabForSearchTarget, useProjectSettingsTabStore } from '@/components/sections/projects/projectSettingsTabs';
import { chatSettingsTabForSearchTarget, useChatSettingsTabStore } from '@/components/sections/ohpichamber/chatSettingsTabs';
import { ompSettingsTabForSearchTarget, useOmpSettingsTabStore } from '@/components/sections/ohpichamber/ompSettingsLayout';
import { themeVariantForSearchTarget, useThemeVariantTabStore } from '@/components/sections/ohpichamber/themeVariantTab';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { getDropdownNavigationKey } from '@/components/ui/dropdown-navigation';
import { isIMECompositionEvent } from '@/lib/ime';
import { useI18n } from '@/lib/i18n';
import {
  resolveSettingsSlug,
  type SettingsPageSlug,
} from '@/lib/settings/metadata';
import { buildSettingsSearchResults, type SettingsSearchAvailabilityContext, type SettingsSearchResult } from '@/lib/settings/search';
import type { MobileStage } from './useSettingsMobileHistory';

const openSettingsTabFor = (itemId: string): void => {
  const chatTab = chatSettingsTabForSearchTarget(itemId);
  if (chatTab) useChatSettingsTabStore.getState().setTab(chatTab);
  const ompTab = ompSettingsTabForSearchTarget(itemId);
  if (ompTab) useOmpSettingsTabStore.getState().setTab(ompTab);
  const themeVariant = themeVariantForSearchTarget(itemId);
  if (themeVariant) useThemeVariantTabStore.getState().setVariant(themeVariant);
};

const PENDING_ITEM_MAX_FRAMES = 30;

function nextUniqueName(baseName: string, existingNames: Iterable<string>): string {
  const existing = new Set(existingNames);
  let name = baseName;
  let counter = 1;
  while (existing.has(name)) {
    name = `${baseName}-${counter}`;
    counter += 1;
  }
  return name;
}

function prepareSettingsSearchTarget(result: SettingsSearchResult): string {
  if (result.id.startsWith('agents.')) {
    const store = useAgentsStore.getState();
    const name = nextUniqueName('new-agent', store.agents.map((agent) => agent.name));
    store.setAgentDraft({ agentId: crypto.randomUUID(), name, description: '', model: null, allowedTools: null });
    store.setSelectedAgent(name);
    return result.id === 'agents.create' ? 'agents.name' : result.id;
  }

  if (result.id.startsWith('commands.')) {
    const store = useCommandsStore.getState();
    const name = nextUniqueName('new-command', store.commands.map((command) => command.name));
    store.setCommandDraft({ name, scope: 'agent' });
    store.setSelectedCommand(name);
    return result.id === 'commands.create' ? 'commands.name' : result.id;
  }

  if (result.id.startsWith('mcp.')) {
    const store = useMcpConfigStore.getState();
    const name = nextUniqueName('new-mcp-server', store.mcpServers.map((server) => server.serverId));
    store.setMcpDraft(createMcpDraft(name));
    store.setSelectedMcp(name);
    return result.id === 'mcp.create' ? 'mcp.server' : result.id;
  }

  if (result.id.startsWith('snippets.')) {
    const store = useSnippetsStore.getState();
    const name = nextUniqueName('new-snippet', store.snippets.map((snippet) => snippet.name));
    store.setSnippetDraft({ name, scope: 'agent' });
    store.setSelectedSnippet(name);
    return result.id === 'snippets.create' ? 'snippets.content' : result.id;
  }

  if (result.id.startsWith('skills.')) {
    const store = useSkillsStore.getState();
    const name = nextUniqueName('new-skill', store.skills.map((skill) => skill.name));
    store.setSkillDraft({ name, scope: 'agent', content: `---\nname: ${name}\ndescription: ""\n---\n\n` });
    store.setSelectedSkill(name);
    return result.id === 'skills.create' ? 'skills.basic-information' : result.id;
  }

  if (result.id === 'providers.connect') {
    useUIStore.getState().setSettingsProvidersConnectRequested(true);
  }

  if (result.id === 'plugins.create') {
    return 'plugins.spec';
  }

  const projectTab = projectSettingsTabForSearchTarget(result.id);
  if (projectTab) {
    useProjectSettingsTabStore.getState().setTab(projectTab);
  }

  openSettingsTabFor(result.id);

  return result.id;
}

interface SettingsSearchOptions {
  settingsSlug: SettingsPageSlug;
  containerRef: React.RefObject<HTMLDivElement | null>;
  searchAvailabilityCtx: SettingsSearchAvailabilityContext;
  visiblePageSlugs?: SettingsPageSlug[];
  getPageTitle: (slug: SettingsPageSlug) => string;
  openPage: (slug: SettingsPageSlug) => void;
  isMobile: boolean;
  setMobileStage: React.Dispatch<React.SetStateAction<MobileStage>>;
}

export function useSettingsSearch({
  settingsSlug, containerRef, searchAvailabilityCtx, visiblePageSlugs, getPageTitle, openPage, isMobile, setMobileStage,
}: SettingsSearchOptions) {
  const { t } = useI18n();
  const [settingsSearchQuery, setSettingsSearchQuery] = React.useState('');
  const [pendingSearchItemId, setPendingSearchItemId] = React.useState<string | null>(null);
  const [activeSearchResultIndex, setActiveSearchResultIndex] = React.useState(0);
  const searchResultRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const activeSearchResultIndexRef = React.useRef(0);

  const settingsSearchResults = React.useMemo(() => {
    return buildSettingsSearchResults({
      query: settingsSearchQuery,
      runtimeCtx: searchAvailabilityCtx,
      visiblePageSlugs,
      t,
      getPageTitle,
    });
  }, [getPageTitle, searchAvailabilityCtx, settingsSearchQuery, t, visiblePageSlugs]);

  const groupedSettingsSearchResults = React.useMemo(() => {
    const groups: Array<{ page: SettingsPageSlug; pageTitle: string; results: SettingsSearchResult[] }> = [];
    const groupByPage = new Map<SettingsPageSlug, { page: SettingsPageSlug; pageTitle: string; results: SettingsSearchResult[] }>();
    for (const result of settingsSearchResults) {
      let group = groupByPage.get(result.page);
      if (!group) {
        group = { page: result.page, pageTitle: result.pageTitle, results: [] };
        groupByPage.set(result.page, group);
        groups.push(group);
      }
      group.results.push(result);
    }
    return groups;
  }, [settingsSearchResults]);

  React.useEffect(() => {
    setActiveSearchResultIndex(0);
    activeSearchResultIndexRef.current = 0;
  }, [settingsSearchQuery]);

  React.useEffect(() => {
    activeSearchResultIndexRef.current = activeSearchResultIndex;
  }, [activeSearchResultIndex]);

  React.useEffect(() => {
    searchResultRefs.current[activeSearchResultIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeSearchResultIndex]);

  React.useEffect(() => {
    if (activeSearchResultIndex >= settingsSearchResults.length) {
      setActiveSearchResultIndex(Math.max(0, settingsSearchResults.length - 1));
    }
    searchResultRefs.current.length = settingsSearchResults.length;
  }, [activeSearchResultIndex, settingsSearchResults.length]);

  const openSearchResult = React.useCallback((result: SettingsSearchResult) => {
    const targetId = prepareSettingsSearchTarget(result);
    setPendingSearchItemId(targetId);
    openPage(result.page);
    if (isMobile) {
      setMobileStage('page-content');
    }
    // The search overlay sits above the page on both surfaces, so leaving the
    // query and its result list open hides the row the jump just revealed.
    setSettingsSearchQuery('');
    if (result.id === 'plugins.create') {
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('ohpichamber:settings-open-plugin-add'));
      }, 50);
    }
  }, [isMobile, openPage, setMobileStage]);

  const handleSettingsSearchKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!settingsSearchQuery.trim() || isIMECompositionEvent(event)) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      setSettingsSearchQuery('');
      return;
    }

    if (settingsSearchResults.length === 0) {
      return;
    }

    const key = getDropdownNavigationKey(event) ?? event.key;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const step = key === 'ArrowDown' ? 1 : -1;
      const count = settingsSearchResults.length;
      setActiveSearchResultIndex((current) => (current + step + count) % count);
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      const safeIndex = ((activeSearchResultIndexRef.current % settingsSearchResults.length) + settingsSearchResults.length) % settingsSearchResults.length;
      const result = settingsSearchResults[safeIndex] ?? settingsSearchResults[0];
      if (result) {
        openSearchResult(result);
      }
    }
  }, [openSearchResult, settingsSearchQuery, settingsSearchResults]);

  const settingsJumpRequest = useUIStore((state) => state.settingsJumpRequest);
  React.useEffect(() => {
    if (!settingsJumpRequest) {
      return;
    }
    useUIStore.getState().clearSettingsJumpRequest();
    if (settingsJumpRequest.itemId) openSettingsTabFor(settingsJumpRequest.itemId);
    setPendingSearchItemId(settingsJumpRequest.itemId);
    openPage(resolveSettingsSlug(settingsJumpRequest.page));
    if (isMobile) {
      setMobileStage('page-content');
    }
  }, [isMobile, openPage, setMobileStage, settingsJumpRequest]);

  React.useEffect(() => {
    const targetId = pendingSearchItemId;
    if (!targetId) {
      return;
    }

    let cancelled = false;
    let attempts = 0;
    let frame = 0;
    const reveal = () => {
      if (cancelled) {
        return;
      }
      const escapedId = globalThis.CSS?.escape
        ? globalThis.CSS.escape(targetId)
        : targetId.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
      const target = containerRef.current?.querySelector<HTMLElement>(`[data-settings-item="${escapedId}"]`);
      if (!target) {
        attempts += 1;
        if (attempts < PENDING_ITEM_MAX_FRAMES) frame = window.requestAnimationFrame(reveal);
        return;
      }
      setPendingSearchItemId(null);
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.setAttribute('data-settings-search-highlight', 'true');
      window.setTimeout(() => {
        target.removeAttribute('data-settings-search-highlight');
      }, 1600);
    };
    frame = window.requestAnimationFrame(reveal);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [containerRef, pendingSearchItemId, settingsSlug]);

  return {
    settingsSearchQuery, setSettingsSearchQuery, settingsSearchResults, groupedSettingsSearchResults,
    activeSearchResultIndex, setActiveSearchResultIndex, searchResultRefs, openSearchResult, handleSettingsSearchKeyDown,
  };
}
