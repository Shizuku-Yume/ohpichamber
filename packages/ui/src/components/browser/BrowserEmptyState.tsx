import React from 'react';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Icon } from '@/components/icon/Icon';
import { OhPiChamberLogo } from '@/components/ui/OhPiChamberLogo';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import {
  fetchDevServers,
  groupDevServersByFolder,
  mergeDevServerCandidates,
  placeDevServerCandidates,
  type DevServerDiscovery,
  type WorkFolder,
} from '@/lib/browser/devServers';
import { useProjectsStore } from '@/stores/useProjectsStore';

import { clearAnnouncedDevServers, useAnnouncedDevServers } from '@/lib/browser/announcedServers';
import { browserUrlLabel, isLoopbackUrl } from '@/lib/browser/url';
import { runningProjectActionPreviewUrls, useTerminalStore } from '@/stores/useTerminalStore';
import { isRemoteWebLoopbackUrl } from '@/lib/browser/devTunnel';
import { isCapacitorApp } from '@/lib/platform';
import { isMobileSurfaceRuntime } from '@/lib/runtimeSurface';
import { hideDevServerPort, showHiddenDevServerPorts, useHiddenDevServerPorts } from '@/lib/browser/hiddenDevServers';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';


const pathLabel = (url: string): string => {
  try {
    const path = new URL(url).pathname;
    return path === '/' ? '' : path;
  } catch {
    return '';
  }
};

const REFRESH_INTERVAL_MS = 2_000;

const isUnreachableFromHere = (): boolean => !isCapacitorApp() && isRemoteWebLoopbackUrl('http://localhost');

export const BrowserEmptyState: React.FC<{
  onOpen: (url: string) => void;
  directory?: string;
  visible: boolean;
}> = ({ onOpen, directory = '', visible }) => {
  const { t } = useI18n();
  const [discovery, setDiscovery] = React.useState<DevServerDiscovery>({ kind: 'loading' });
  const announced = useAnnouncedDevServers(directory);
  const actionUrls = useTerminalStore(useShallow((state) => runningProjectActionPreviewUrls(state.sessions)));
  const [remoteOnly] = React.useState(() => isUnreachableFromHere());

  React.useEffect(() => {
    if (!visible) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();

    const poll = () => {
      void fetchDevServers(controller.signal, directory).then((result) => {
        if (!active) return;
        setDiscovery(result);
        timer = setTimeout(poll, REFRESH_INTERVAL_MS);
      });
    };
    poll();

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller.abort();
    };
  }, [directory, visible]);

  const projects = useProjectsStore((state) => state.projects);
  const worktreesByProject = useSessionWorktreeStore((state) => state.availableWorktreesByProject);
  const folders = React.useMemo<WorkFolder[]>(() => [
    ...projects.map((project) => ({ path: project.path, projectPath: project.path, label: project.label })),
    ...[...worktreesByProject].flatMap(([projectPath, worktrees]) => (
      worktrees.map((worktree) => ({
        path: worktree.path, projectPath, label: worktree.title?.trim() || worktree.branch?.trim() || worktree.label,
      }))
    )),
  ], [projects, worktreesByProject]);

  const candidates = React.useMemo(() => placeDevServerCandidates({
    candidates: mergeDevServerCandidates({
      announced,
      actionUrls,
      discovered: discovery.kind === 'ready' ? discovery.servers : null,
    }),
    folders,
    directory,
  }), [actionUrls, announced, directory, discovery, folders]);
  const hiddenPorts = useHiddenDevServerPorts();
  const [showOutsideWork, setShowOutsideWork] = React.useState(false);
  const visibleCandidates = React.useMemo(
    () => candidates.filter((candidate) => candidate.announced || (
      !hiddenPorts.includes(candidate.port)
      && (showOutsideWork || (!candidate.outsideWork && !candidate.notWebPage && !candidate.browserProcess))
    )),
    [candidates, hiddenPorts, showOutsideWork],
  );
  const groups = React.useMemo(() => groupDevServersByFolder(visibleCandidates), [visibleCandidates]);
  const hiddenCount = candidates.length - visibleCandidates.length;
  const unreachableHere = (url: string): boolean => remoteOnly && isLoopbackUrl(url);

  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 overflow-hidden bg-background p-6 text-center">
      <OhPiChamberLogo width={110} height={110} className="shrink-0 opacity-20" />
      <div className="flex shrink-0 flex-col gap-1">
        <span className="typography-ui-header text-foreground">{t('contextPanel.browser.empty')}</span>
        <span className="typography-micro text-muted-foreground">{t('contextPanel.browser.emptyHint')}</span>
      </div>

      {candidates.length > 0 ? (
        <div className="flex min-h-0 w-full max-w-lg flex-col gap-1">
          <span className="shrink-0 typography-micro text-start text-muted-foreground">
            {announced.length > 0
              ? t('contextPanel.browser.devServers.justStarted')
              : t('contextPanel.browser.devServers.title')}
          </span>
          {visibleCandidates.some((candidate) => unreachableHere(candidate.url)) ? (
            <span className="shrink-0 pb-1 text-start typography-micro text-muted-foreground">
              {t('contextPanel.browser.devServers.remoteOnly')}
            </span>
          ) : null}
          <ScrollableOverlay outerClassName="min-h-0" className="flex flex-col gap-3 pe-0.5 text-start" disableHorizontal>
            {groups.map(({ folderPath, folderName, folderIsWorktree, servers }) => (
              <section key={folderPath ?? ''} className="flex shrink-0 flex-col">
                {folderName || groups.length > 1 ? (
                  <h3 className="flex min-w-0 items-center gap-1.5 typography-ui-label text-muted-foreground" title={folderPath ?? undefined}>
                    {folderName ? (
                      <Icon name={folderIsWorktree ? 'worktree' : 'folder'} className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : null}
                    <span className="truncate" dir="auto">{folderName ?? t('sessions.archivePage.other')}</span>
                  </h3>
                ) : null}
                {servers.map((candidate) => {
                  const unreachable = unreachableHere(candidate.url);
                  const address = (browserUrlLabel(candidate.url) || candidate.url) + pathLabel(candidate.url);
                  const title = candidate.page?.title || candidate.command;
                  return (
                    <div key={candidate.port} className="group/server flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size={isMobileSurfaceRuntime() ? 'default' : 'sm'}
                        className={cn('min-w-0 flex-1 justify-start text-start pointer-coarse:min-h-11', unreachable && 'cursor-default opacity-60')}
                        aria-disabled={unreachable || undefined}
                        title={[candidate.page?.title, candidate.command].filter(Boolean).join(' · ') || undefined}
                        onClick={() => {
                          if (unreachable) return;
                          clearAnnouncedDevServers(directory);
                          onOpen(candidate.url);
                        }}
                      >
                        {candidate.page?.icon ? (
                          <img src={candidate.page.icon} alt="" className="size-3.5 shrink-0 object-contain" />
                        ) : (
                          <Icon name="global" className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        )}
                        {title ? <span className="min-w-0 truncate" dir="auto">{title}</span> : null}
                        <span
                          className={cn('min-w-0 truncate tabular-nums', title && 'ms-auto max-w-1/2 shrink-0 typography-micro text-muted-foreground')}
                          dir="ltr"
                          title={address}
                        >
                          {address}
                        </span>
                      </Button>
                      {candidate.announced ? (
                        <span className="size-8 shrink-0 pointer-coarse:size-11" aria-hidden="true" />
                      ) : (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="text-muted-foreground opacity-0 group-hover/server:opacity-100 focus-visible:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100"
                              onClick={() => hideDevServerPort(candidate.port)}
                              aria-label={t('contextPanel.browser.devServers.hide', { port: candidate.port })}
                            >
                              <Icon name="eye-off" className="size-3.5" aria-hidden="true" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent sideOffset={6}>{t('contextPanel.browser.devServers.hide', { port: candidate.port })}</TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                  );
                })}
              </section>
            ))}
          </ScrollableOverlay>
          {hiddenCount > 0 ? (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="shrink-0 self-start text-muted-foreground"
              onClick={() => {
                showHiddenDevServerPorts();
                setShowOutsideWork(true);
              }}
            >
              {hiddenCount === 1
                ? t('contextPanel.browser.devServers.showHiddenSingle', { count: hiddenCount })
                : t('contextPanel.browser.devServers.showHiddenPlural', { count: hiddenCount })}
            </Button>
          ) : null}
        </div>
      ) : null}

      {candidates.length === 0 && discovery.kind === 'unavailable' ? (
        <span className="typography-micro text-muted-foreground">
          {t('contextPanel.browser.devServers.unavailable')}
        </span>
      ) : null}
    </div>
  );
};
