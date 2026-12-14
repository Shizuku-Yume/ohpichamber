import { usePlanActions } from '@/components/session/project-context/usePlanActions';
import { useSessionKnowledgePins } from '@/components/session/project-context/useSessionKnowledgePins';
import { KnowledgePinToggle } from '@/components/session/project-context/KnowledgeActions';
import { toast } from '@/components/ui/toast';
import { PlanTodos } from '@/components/session/project-context/PlanTodos';
import React from 'react';
import { PreviewToggleButton } from './PreviewToggleButton';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessions } from '@/sync/sync-context';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { useGitStore } from '@/stores/useGitStore';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { copyTextToClipboard } from '@/lib/clipboard';
import { parsePlanMarkdown, resolveProjectContextId, type SavedProjectPlanTarget } from '@/lib/projectContextApi';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { TodoSendDialog } from '@/components/session/TodoSendDialog';
import { Icon } from "@/components/icon/Icon";
import { useMessageTTS } from '@/hooks/useMessageTTS';
import { useI18n } from '@/lib/i18n';
import { useBtwPanelState } from '@/components/chat/btw/useBtwPanelState';
import { PlanEditor } from './PlanEditor';
import { usePlanDocument } from './usePlanDocument';
import { usePlanSend } from './usePlanSend';

type PlanViewProps = {
  targetPath?: string | null;
  /** Saved project plan to open, with the project that owns it. The owner is
      part of the prop so the view never guesses it from the current directory:
      plan tabs outlive directory changes (persisted context tabs, mobile
      overlays), and for managed chats the owner is not a registered project a
      directory lookup could ever find. */
  savedProjectPlan?: SavedProjectPlanTarget | null;
  onNavigatedToChat?: () => void;
};

const NO_PROJECT = { id: '', path: '' };

const normalize = (value: string): string => {
  if (!value) return '';
  const replaced = value.replace(/\\/g, '/');
  return replaced === '/' ? '/' : replaced.replace(/\/+$/, '');
};

const toDisplayPath = (resolvedPath: string, options: { currentDirectory: string; homeDirectory: string }): string => {
  const current = normalize(options.currentDirectory);
  const home = normalize(options.homeDirectory);
  const normalized = normalize(resolvedPath);

  if (current && normalized.startsWith(current + '/')) {
    return normalized.slice(current.length + 1);
  }

  if (home && normalized === home) {
    return '~';
  }

  if (home && normalized.startsWith(home + '/')) {
    return `~${normalized.slice(home.length)}`;
  }

  return normalized;
};

const resolveProjectRefForDirectory = (
  directory: string,
  projects: Array<{ id: string; path: string }>,
  activeProjectId: string | null,
): { id: string; path: string } | null => {
  const normalized = normalize(directory.trim());
  if (!normalized) {
    return null;
  }

  const activeProject = activeProjectId
    ? projects.find((project) => project.id === activeProjectId) ?? null
    : null;

  if (activeProject?.path) {
    const activePath = normalize(activeProject.path);
    if (normalized === activePath || normalized.startsWith(`${activePath}/`)) {
      return { id: activeProject.id, path: activeProject.path };
    }
  }

  const match = projects
    .filter((project) => {
      const projectPath = normalize(project.path);
      return normalized === projectPath || normalized.startsWith(`${projectPath}/`);
    })
    .sort((left, right) => normalize(right.path).length - normalize(left.path).length)[0];

  return match ? { id: match.id, path: match.path } : null;
};

const subscribeActiveRuntimeKey = (onStoreChange: () => void): (() => void) => {
  return subscribeRuntimeEndpointChanged(() => onStoreChange());
};

export const PlanView: React.FC<PlanViewProps> = ({ targetPath = null, savedProjectPlan = null, onNavigatedToChat }) => {
  const { t } = useI18n();
  const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
  const sessions = useSessions();
  const homeDirectory = useDirectoryStore((state) => state.homeDirectory);
  const projects = useProjectsStore((state) => state.projects);
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const gitDirectories = useGitStore((state) => state.directories);
  const effectiveDirectory = useEffectiveDirectory() ?? '';
  const activeRuntimeKey = React.useSyncExternalStore(subscribeActiveRuntimeKey, getRuntimeKey, getRuntimeKey);
  const [copiedContent, setCopiedContent] = React.useState(false);
  const copiedContentTimeoutRef = React.useRef<number | null>(null);
  React.useEffect(() => () => {
    if (copiedContentTimeoutRef.current !== null) window.clearTimeout(copiedContentTimeoutRef.current);
  }, []);

  const session = React.useMemo(() => {
    if (!currentSessionId) return null;
    return sessions.find((s) => s.sessionId === currentSessionId) ?? null;
  }, [currentSessionId, sessions]);

  const sessionDirectory = React.useMemo(() => {
    return normalize(session ? resolveGlobalSessionDirectory(session) ?? '' : '');
  }, [session]);
  const projectDirectory = React.useMemo(
    () => normalize(effectiveDirectory || sessionDirectory),
    [effectiveDirectory, sessionDirectory],
  );
  const currentProjectRef = React.useMemo(
    () => resolveProjectRefForDirectory(projectDirectory, projects, activeProjectId),
    [activeProjectId, projectDirectory, projects],
  );
  const savedPlanProjectId = savedProjectPlan?.projectRef.id ?? null;
  const savedPlanProjectPath = savedProjectPlan?.projectRef.path ?? null;
  const savedPlanProjectRef = React.useMemo(
    () => savedPlanProjectId && savedPlanProjectPath
      ? { id: savedPlanProjectId, path: savedPlanProjectPath }
      : null,
    [savedPlanProjectId, savedPlanProjectPath],
  );
  const savedPlanId = savedProjectPlan?.planId ?? null;
  const planLink = useProjectContextStore((state) => {
    if (!savedPlanProjectRef || !savedPlanId) return null;
    return state.entries[resolveProjectContextId(savedPlanProjectRef)]?.plans.find((plan) => plan.id === savedPlanId) ?? null;
  });
  const planActions = usePlanActions(savedPlanProjectRef ?? NO_PROJECT);
  const { pinnedPlanIds, togglePin } = useSessionKnowledgePins();
  const togglePlanPin = React.useCallback(async (planId: string, pinned: boolean) => {
    if (!await togglePin('plan', planId, pinned)) toast.error(t('rightSidebar.contextNotesTodo.toast.updatePlanFailed'));
  }, [t, togglePin]);
  const isManagedChatPlan = savedPlanProjectRef?.id === CHAT_DRAFT_PROJECT_ID;
  const canCreateWorktree = React.useMemo(
    () => {
      const sendTarget = savedPlanProjectRef ?? currentProjectRef;
      return sendTarget ? gitDirectories.get(sendTarget.path)?.isGitRepo === true : false;
    },
    [currentProjectRef, gitDirectories, savedPlanProjectRef],
  );
  const {
    content, handleContentChange, hasDocument, heldForMove, loadedProjectPlanId, loadedProjectPlanPath,
    loading, loadError, previewContent, resolvedPath, saveError, saveMdViewMode, viewMode,
  } = usePlanDocument({ activeRuntimeKey, homeDirectory, savedPlanId, savedPlanProjectRef, sessionDirectory, targetPath });
  const displayPath = React.useMemo(() => {
    if (!resolvedPath || !sessionDirectory || !homeDirectory) {
      return resolvedPath;
    }
    return toDisplayPath(resolvedPath, { currentDirectory: sessionDirectory, homeDirectory });
  }, [resolvedPath, sessionDirectory, homeDirectory]);
  const { isPlaying: isTTSPlaying, play: playTTS, stop: stopTTS } = useMessageTTS();
  const showMessageTTSButtons = useConfigStore((state) => state.showMessageTTSButtons);
  const planFileLabel = React.useMemo(() => {
    return displayPath ? displayPath.split('/').pop() || t('planView.file.defaultName') : t('planView.file.defaultName');
  }, [displayPath, t]);
  // Comments name the plan by its full path, as Files does for a file.
  const commentFileLabel = resolvedPath ?? loadedProjectPlanPath ?? planFileLabel;
  const parsedTitle = React.useMemo(() => {
    if (!content.trim()) {
      return t('planView.title.default');
    }
    return parsePlanMarkdown(content, t('planView.title.default')).title;
  }, [content, t]);
  const sendPromptTitle = React.useMemo(() => parsedTitle.trim() || t('planView.title.default'), [parsedTitle, t]);
  const { handleConfirmPlanSend, isPlanSendSubmitting, openParallel, pendingPlanSend, setPendingPlanSend } = usePlanSend({
    canCreateWorktree, content, currentProjectRef, isManagedChatPlan, onNavigatedToChat, resolvedPath,
    savedPlanId, savedPlanProjectRef, sendPromptTitle,
  });
  const mobile = useUIStore((state) => state.isMobile);
  const btw = useBtwPanelState(currentSessionId);
  const showParallel = !mobile && !isManagedChatPlan && savedPlanId && loadedProjectPlanId === savedPlanId
    && (btw.collapsed || (!btw.pending && !btw.ephemeralRecordId));

  return (
    <div className="relative flex h-full min-h-0 min-w-0 w-full flex-col overflow-hidden bg-background">
      <div className="flex min-w-0 items-center gap-2 border-b border-border/40 px-3 py-1.5 flex-shrink-0">
        <div className="min-w-0 flex-1">
          <div className="typography-ui-label font-medium truncate">{parsedTitle}</div>
          {loadError ? (
            <div className="typography-micro text-[color:var(--status-error)] truncate" title={loadError}>
              {t('planView.error.loadFailed')}
            </div>
          ) : null}
          {saveError ? (
            <div className="typography-micro text-[color:var(--status-error)] truncate" title={saveError}>
              {t('planView.error.saveFailed')}
            </div>
          ) : null}
        </div>
        {hasDocument ? (
          <div className="flex items-center gap-1">
            {planLink ? <>
              <KnowledgePinToggle pinned={pinnedPlanIds.has(planLink.id)} onToggle={() => void togglePlanPin(planLink.id, !pinnedPlanIds.has(planLink.id))} />
            </> : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="h-6 w-6 p-0" aria-label={t('rightSidebar.contextNotesTodo.actions.more')}>
                  <Icon name="more" className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger disabled={!content.trim() || isManagedChatPlan}>
                    {t('planView.actions.improve')}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem onClick={() => setPendingPlanSend({ action: 'improve', target: 'session' })} disabled={isManagedChatPlan}>
                      {t('planView.actions.sendToNewSession')}
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setPendingPlanSend({ action: 'improve', target: 'worktree' })} disabled={!canCreateWorktree}>
                      {t('planView.actions.sendToNewWorktreeSession')}
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                {planLink ? <>
                  <DropdownMenuSeparator />
                  {planActions.actionsFor(planLink).map((item) => <DropdownMenuItem key={item.id} onClick={item.onSelect} disabled={item.disabled || planActions.movingPlanId === planLink.id} className={item.destructive ? 'text-destructive' : undefined}>{item.label}</DropdownMenuItem>)}
                </> : null}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-6 gap-1 px-2"
                      aria-label={t('planView.actions.implementPlanAria')}
                      disabled={!content.trim() || isManagedChatPlan}
                    >
                      <Icon name="code" className="size-3.5" />
                      {t('planView.actions.implement')}
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent sideOffset={8}>{t('planView.actions.implement')}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onClick={() => setPendingPlanSend({ action: 'implement', target: 'session' })}
                  disabled={isManagedChatPlan}
                >
                  {t('planView.actions.sendToNewSession')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setPendingPlanSend({ action: 'implement', target: 'worktree' })}
                  disabled={!canCreateWorktree}
                >
                  {t('planView.actions.sendToNewWorktreeSession')}
                </DropdownMenuItem>
                {showParallel && (
                  <DropdownMenuItem disabled={heldForMove || isPlanSendSubmitting} onClick={() => void openParallel()}>
                    {t('commandPalette.item.openMultiRun')}
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            <PreviewToggleButton
              currentMode={viewMode}
              onToggle={() => saveMdViewMode(viewMode === 'preview' ? 'edit' : 'preview')}
            />
            {viewMode === 'preview' && showMessageTTSButtons && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-5 w-5 p-0"
                    aria-label={isTTSPlaying ? t('planView.tts.stopSpeaking') : t('planView.tts.readAloud')}
                    onClick={() => {
                      if (isTTSPlaying) {
                        stopTTS();
                      } else if (content.trim()) {
                        void playTTS(content);
                      }
                    }}
                  >
                    <Icon name="volume-up" className={isTTSPlaying ? 'h-4 w-4 text-[var(--primary-text)]' : 'h-4 w-4'} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent sideOffset={8}>
                  {isTTSPlaying ? t('planView.tts.stopSpeaking') : t('planView.tts.readAloud')}
                </TooltipContent>
              </Tooltip>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                const result = await copyTextToClipboard(content);
                if (result.ok) {
                  setCopiedContent(true);
                  if (copiedContentTimeoutRef.current !== null) {
                    window.clearTimeout(copiedContentTimeoutRef.current);
                  }
                  copiedContentTimeoutRef.current = window.setTimeout(() => {
                    setCopiedContent(false);
                  }, 1200);
                } else {
                  // ignored
                }
              }}
              className="h-5 w-5 p-0"
              title={t('planView.actions.copyPlanContents')}
              aria-label={t('planView.actions.copyPlanContents')}
            >
              {copiedContent ? (
                <Icon name="check" className="h-4 w-4 text-[color:var(--status-success)]" />
              ) : (
                <Icon name="clipboard" className="h-4 w-4" />
              )}
            </Button>
          </div>
        ) : null}
      </div>

      <TodoSendDialog
        open={pendingPlanSend !== null}
        onOpenChange={(open) => {
          if (!open && !isPlanSendSubmitting) {
            setPendingPlanSend(null);
          }
        }}
        target={pendingPlanSend?.target ?? 'session'}
        projectDirectory={savedPlanProjectRef?.path ?? currentProjectRef?.path ?? null}
        submitting={isPlanSendSubmitting}
        allowRunAsGoal={pendingPlanSend?.action === 'implement'}
        onConfirm={handleConfirmPlanSend}
      />

      <PlanEditor
        commentFileLabel={commentFileLabel}
        content={content}
        handleContentChange={handleContentChange}
        heldForMove={heldForMove}
        loading={loading}
        planFileLabel={planFileLabel}
        previewContent={previewContent}
        resolvedPath={resolvedPath}
        viewMode={viewMode}
      />
      {savedPlanProjectRef && savedPlanId && hasDocument ? <PlanTodos projectRef={savedPlanProjectRef} planId={savedPlanId} /> : null}
    </div>
  );
};
