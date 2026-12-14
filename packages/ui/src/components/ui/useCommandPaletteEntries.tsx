import React from 'react';
import { appearanceCommands } from './commandPaletteAppearance';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { settingsPageTitleKey } from '@/lib/settings/pageTitle';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { toast } from '@/components/ui';
import { createWorktreeSession } from '@/lib/worktreeSessionCreator';
import { showRuntimeStatus } from '@/lib/runtimeStatus';
import { canUseElectronDesktopIPC, getMiniChatRuntimeArgs, invokeDesktop, isDesktopShell, isWebRuntime } from '@/lib/desktop';
import { getSettingsNavIcon, SETTINGS_PAGE_METADATA, type SettingsRuntimeContext } from '@/lib/settings/metadata';
import { Icon } from "@/components/icon/Icon";
import { McpIcon } from '@/components/icons/McpIcon';
import { ArrowsMerge } from '@/components/icons/ArrowsMerge';
import { useI18n } from '@/lib/i18n';
import { sessionEvents } from '@/lib/sessionEvents';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { openParallelComposer } from '@/lib/multirun/openParallelComposer';
import { resolveProjectActionIconName } from '@/lib/projectActions';
import { problemMessage } from '@/lib/problemMessage';
import { normalizePath } from './commandPaletteSearch';

type ProjectActionLike = { id: string; name: string };
type ProjectActionRunLike = { status: string };
type ProjectActionsRunnerLike = {
  available: boolean;
  actions: ProjectActionLike[];
  runOf: (action: ProjectActionLike) => ProjectActionRunLike | null;
  stop: (action: ProjectActionLike) => void;
  select: (action: ProjectActionLike) => void;
  run: (action: ProjectActionLike) => void;
};
// Deferred to task 09 when landed; safe stub in the meantime
const useProjectActions = (): ProjectActionsRunnerLike | null => null;
const useObserveProjectActionRuns = (_enabled: boolean) => { };

type CommandEntry = {
  id: string;
  title: string;
  icon: React.ReactNode;
  shortcutId?: string;
  searchText: string;
  detail?: string;
  keywords?: string;
  secondary?: boolean;
  onSelect: () => void;
};

export function useCommandPaletteEntries(isCommandPaletteOpen: boolean, isMobile: boolean, close: () => void) {
  const { t } = useI18n();
  const setSettingsDialogOpen = useUIStore((s) => s.setSettingsDialogOpen);
  const setSettingsPage = useUIStore((s) => s.setSettingsPage);
  const setSessionSwitcherOpen = useUIStore((s) => s.setSessionSwitcherOpen);
  const toggleSidebar = useUIStore((s) => s.toggleSidebar);
  const openContextOverview = useUIStore((s) => s.openContextOverview);
  const openContextSurface = useUIStore((s) => s.openContextSurface);
  const setArchivePageOpen = useUIStore((s) => s.setArchivePageOpen);
  const setProjectContextTab = useUIStore((s) => s.setProjectContextTab);

  const openNewSessionDraft = useSessionUIStore((s) => s.openNewSessionDraft);
  const currentSessionId = useSessionUIStore((s) => s.currentSessionId);
  const currentDirectory = useDirectoryStore((s) => s.currentDirectory);
  const activeProject = useProjectsStore((s) => s.getActiveProject());
  const projectActions = useProjectActions();
  useObserveProjectActionRuns(isCommandPaletteOpen);

  const run = React.useCallback(
    (fn: () => void | boolean | Promise<void>) => () => {
      close();
      void fn();
    },
    [close],
  );

  const overviewAvailable = useUIStore((state) => state.overviewFeatureAvailable);
  const commands = React.useMemo<CommandEntry[]>(() => {
    const list: CommandEntry[] = [
      {
        id: 'new-session',
        title: t('commandPalette.item.newSession'),
        icon: <Icon name="add" className="me-2 h-4 w-4" />,
        shortcutId: 'new_chat',
        searchText: t('commandPalette.item.newSession'),
        onSelect: run(() => {
          setSessionSwitcherOpen(false);
          openNewSessionDraft();
        }),
      },
      {
        id: 'new-worktree',
        title: t('commandPalette.item.quickWorktree'),
        icon: <Icon name="flashlight" className="me-2 h-4 w-4" />,
        shortcutId: 'new_chat_worktree',
        searchText: t('commandPalette.item.quickWorktree'),
        onSelect: run(() => {
          void createWorktreeSession();
        }),
      },
      {
        id: 'new-worktree-dialog',
        title: t('commandPalette.item.newWorktreeDialog'),
        icon: <Icon name="git-branch" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.newWorktreeDialog'),
        onSelect: run(() => {
          useUIStore.getState().setNewWorktreeDialogOpen(true);
        }),
      },
      {
        id: 'add-project',
        title: t('commandPalette.item.addProject'),
        icon: <Icon name="folder-add" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.addProject'),
        onSelect: run(() => {
          sessionEvents.requestDirectoryDialog();
        }),
      },
      {
        id: 'toggle-sidebar',
        title: isMobile
          ? t('commandPalette.item.showSessionSwitcher')
          : t('commandPalette.item.toggleSidebar'),
        icon: <Icon name="layout-left" className="me-2 h-4 w-4" />,
        shortcutId: 'toggle_sidebar',
        searchText: isMobile
          ? t('commandPalette.item.showSessionSwitcher')
          : t('commandPalette.item.toggleSidebar'),
        onSelect: run(() => {
          if (isMobile) {
            const { isSessionSwitcherOpen } = useUIStore.getState();
            setSessionSwitcherOpen(!isSessionSwitcherOpen);
          } else {
            toggleSidebar();
          }
        }),
      },
      {
        id: 'toggle-terminal',
        title: t('commandPalette.item.toggleTerminal'),
        icon: <Icon name="terminal-box" className="me-2 h-4 w-4" />,
        shortcutId: 'toggle_terminal',
        searchText: t('commandPalette.item.toggleTerminal'),
        onSelect: run(() => {
          if (currentDirectory) openContextSurface(currentDirectory, 'terminal');
        }),
      },
      {
        id: 'context-usage',
        title: t('commandPalette.item.showContextUsage'),
        icon: <Icon name="pie-chart" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.showContextUsage'),
        onSelect: run(() => {
          if (currentDirectory) openContextOverview(currentDirectory);
        }),
      },
      ...appearanceCommands(t, run),
      {
        id: 'open-status',
        secondary: true,
        title: t('commandPalette.item.showRuntimeStatus'),
        icon: <Icon name="pulse" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.showRuntimeStatus'),
        onSelect: run(() => {
          void showRuntimeStatus();
        }),
      },
      {
        id: 'open-settings',
        title: t('commandPalette.item.openSettings'),
        icon: <Icon name="settings-3" className="me-2 h-4 w-4" />,
        shortcutId: 'open_settings',
        searchText: t('commandPalette.item.openSettings'),
        onSelect: run(() => setSettingsDialogOpen(true)),
      },
    ];
    if (overviewAvailable) {
      list.push({
        id: 'open-overview',
        secondary: true,
        title: t('overview.title'),
        icon: <Icon name="compass-3" className="me-2 h-4 w-4" />,
        searchText: t('overview.title'),
        onSelect: run(() => useUIStore.getState().setOverviewOpen(true)),
      });
    }
    list.push({
      id: 'open-source-board',
      secondary: true,
      title: t('sourceBoard.title'),
      icon: <Icon name="git-pull-request" className="me-2 h-4 w-4" />,
      shortcutId: 'toggle_source_board',
      searchText: t('sourceBoard.title'),
      onSelect: run(() => useUIStore.getState().setSourceBoardOpen(true)),
    });
    list.push({
      id: 'reload-ui',
      secondary: true,
      title: t('commandPalette.item.reloadUi'),
      icon: <Icon name="refresh" className="me-2 h-4 w-4" />,
      searchText: t('commandPalette.item.reloadUi'),
      onSelect: run(() => window.location.reload()),
    });
    list.push(
      {
        id: 'copy-session-id',
        secondary: true,
        title: t('commandPalette.item.copySessionId'),
        icon: <Icon name="file-copy" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.copySessionId'),
        onSelect: run(() => {
          if (!currentSessionId) return;
          void copyTextToClipboard(currentSessionId)
            .then((result) => {
              if (result.ok) {
                toast.success(t('sessions.sidebar.session.copyId.success'));
                return;
              }
              toast.error(t('sessions.sidebar.session.copyId.error'));
            })
            .catch((error) => toast.error(problemMessage(error, t('sessions.sidebar.session.copyId.error'))));
        }),
      },
      {
        id: 'open-multi-run',
        secondary: true,
        title: t('commandPalette.item.openMultiRun'),
        icon: <ArrowsMerge className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.openMultiRun'),
        onSelect: run(() => {
          setSessionSwitcherOpen(false);
          openParallelComposer();
        }),
      },
      {
        id: 'open-archive',
        secondary: true,
        title: t('commandPalette.item.openArchive'),
        icon: <Icon name="archive" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.openArchive'),
        onSelect: run(() => {
          setSessionSwitcherOpen(false);
          setArchivePageOpen(true);
        }),
      },
      {
        id: 'open-notes',
        secondary: true,
        title: t('commandPalette.item.openNotes'),
        icon: <Icon name="sticky-note" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.openNotes'),
        onSelect: run(() => {
          if (currentDirectory) {
            setProjectContextTab('notes');
            openContextSurface(currentDirectory, 'notes');
          }
        }),
      },
      {
        id: 'open-todos',
        secondary: true,
        title: t('commandPalette.item.openTodos'),
        icon: <Icon name="checkbox-circle" className="me-2 h-4 w-4" />,
        searchText: t('commandPalette.item.openTodos'),
        onSelect: run(() => {
          if (currentDirectory) {
            setProjectContextTab('todos');
            openContextSurface(currentDirectory, 'notes');
          }
        }),
      },
    );

    list.push({
      id: 'toggle-memory-debug',
      secondary: true,
      title: t('commandPalette.item.toggleMemoryDebug'),
      icon: <Icon name="bug" className="me-2 h-4 w-4" />,
      searchText: t('commandPalette.item.toggleMemoryDebug'),
      onSelect: run(() => {
        window.dispatchEvent(new CustomEvent('ohpichamber:memory-debug-toggle'));
      }),
    });
    if (projectActions?.available) {
      list.push({
        id: 'open-project-actions',
        secondary: true,
        title: t('commandPalette.item.openProjectActions'),
        icon: <Icon name="play" className="me-2 h-4 w-4" />,
        shortcutId: 'open_project_actions',
        searchText: t('commandPalette.item.openProjectActions'),
        onSelect: run(() => useUIStore.getState().setProjectActionsDialogOpen(true)),
      });
      for (const action of projectActions.actions) {
        const actionRun = projectActions.runOf(action);
        if (actionRun?.status === 'stopping') continue;
        const title = actionRun
          ? t('commandPalette.item.stopProjectAction', { name: action.name })
          : t('commandPalette.item.runProjectAction', { name: action.name });
        list.push({
          id: `project-action:${action.id}`,
          secondary: true,
          title,
          icon: <Icon name={actionRun ? 'stop' : resolveProjectActionIconName(action)} className="me-2 h-4 w-4" />,
          searchText: title,
          onSelect: run(() => {
            if (actionRun) {
              projectActions.stop(action);
              return;
            }
            projectActions.select(action);
            projectActions.run(action);
          }),
        });
      }
    }
    if (canUseElectronDesktopIPC()) {
      list.splice(1, 0, {
        id: 'new-mini-chat',
        title: t('commandPalette.item.newMiniChat'),
        icon: <Icon name="window" className="me-2 h-4 w-4" />,
        shortcutId: 'new_mini_chat',
        searchText: t('commandPalette.item.newMiniChat'),
        onSelect: run(() => {
          void invokeDesktop('desktop_open_draft_mini_chat_window', {
            directory: normalizePath(currentDirectory || activeProject?.path || ''),
            projectId: activeProject?.id ?? null,
            ...getMiniChatRuntimeArgs(),
          }).catch((error) => {
            console.warn('[command-palette] failed to open draft mini chat window', error);
          });
        }),
      });
    }
    return list;
  }, [
    t,
    run,
    isMobile,
    setSessionSwitcherOpen,
    openNewSessionDraft,
    toggleSidebar,
    openContextSurface,
    currentDirectory,
    openContextOverview,
    setSettingsDialogOpen,
    activeProject?.id,
    activeProject?.path,
    currentSessionId,
    setArchivePageOpen,
    setProjectContextTab,
    projectActions,
    overviewAvailable,
  ]);

  const settingsRuntimeCtx = React.useMemo<SettingsRuntimeContext>(() => {
    const isDesktop = isDesktopShell();
    return { isWeb: !isDesktop && isWebRuntime(), isDesktop, isMobile };
  }, [isMobile]);
  const settingsEntries = React.useMemo<CommandEntry[]>(() => {
    return SETTINGS_PAGE_METADATA
      .filter((p) => p.slug !== 'home')
      .filter((p) => (p.isAvailable ? p.isAvailable(settingsRuntimeCtx) : true))
      .map((page) => {
        const iconName = getSettingsNavIcon(page.slug) ?? 'settings-3';
        const keywords = (page.keywords ?? []).join(' ');
        const title = t(settingsPageTitleKey(page.slug));
        return {
          id: `settings:${page.slug}`,
          title,
          icon: page.slug === 'mcp'
            ? <McpIcon className="me-2 h-4 w-4" />
            : <Icon name={iconName} className="me-2 h-4 w-4" />,
          searchText: `${title} ${page.title} ${page.group} ${keywords}`,
          onSelect: run(() => {
            setSettingsPage(page.slug);
            setSettingsDialogOpen(true);
          }),
        } satisfies CommandEntry;
      });
  }, [settingsRuntimeCtx, run, setSettingsPage, setSettingsDialogOpen, t]);

  const handleOpenProject = React.useCallback(
    (projectId: string, projectPath: string) => {
      close();
      openNewSessionDraft({ selectedProjectId: projectId, directoryOverride: projectPath });
    },
    [close, openNewSessionDraft],
  );

  return { commands, settingsEntries, handleOpenProject };
}
