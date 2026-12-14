import { Button } from './button';
import React from 'react';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useUIStore } from '@/stores/useUIStore';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { useDeviceInfo } from '@/lib/device';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import type { Session } from '@ohpichamber/agent-contract';
import { formatShortcutForDisplay, getEffectiveShortcutCombo } from '@/lib/shortcuts';
import { Icon } from "@/components/icon/Icon";
import { rankBySubsequence } from '@/lib/search/subsequenceSearch';
import { matchSegments, type MatchRange } from '@/lib/search/matchSegments';
import { MatchHighlight } from './MatchHighlight';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { fileRowMatchRanges, projectRowMatchRanges } from './commandPaletteMatches';
import { MessageHitItem } from './commandPaletteMessages';
import { matchesWordStarts, NO_RANGES } from './commandPaletteSearch';
import { useCommandPaletteEntries } from './useCommandPaletteEntries';
import { useCommandPaletteConversations } from './useCommandPaletteConversations';
import { useCommandPaletteFiles, type FileHit } from './useCommandPaletteFiles';

const LRM = '\u200E';

const Matched: React.FC<{ text: string; ranges: ReadonlyArray<MatchRange> }> = ({ text, ranges }) => (
  ranges.length > 0 ? <MatchHighlight segments={matchSegments(text, ranges)} /> : <>{text}</>
);

const LeadingTruncated: React.FC<{ text: string; ranges: ReadonlyArray<MatchRange>; className?: string }> = ({ text, ranges, className }) => (
  <span
    className={cn('oc-ui-start-align min-w-0 truncate text-muted-foreground', className)}
    style={{ direction: 'rtl' }}
    title={text}
  >
    {LRM}<Matched text={text} ranges={ranges} />{LRM}
  </span>
);

export const CommandPalette: React.FC = () => {
  const { t } = useI18n();

  const isCommandPaletteOpen = useUIStore((s) => s.isCommandPaletteOpen);
  const setCommandPaletteOpen = useUIStore((s) => s.setCommandPaletteOpen);
  const shortcutOverrides = useUIStore((s) => s.shortcutOverrides);
  const { isMobile } = useDeviceInfo();
  const close = React.useCallback(() => setCommandPaletteOpen(false), [setCommandPaletteOpen]);

  const inputRef = React.useRef<HTMLInputElement>(null);
  const [query, setQuery] = React.useState('');
  const debouncedQuery = useDebouncedValue(query, 200);
  const trimmedQuery = debouncedQuery.trim();
  const liveTrimmed = query.trim();
  const hasQuery = liveTrimmed.length > 0;
  const [view, setView] = React.useState<'all' | 'messages'>('all');
  const leaveMessagesView = React.useCallback(() => {
    setView('all');
    inputRef.current?.focus();
  }, []);

  React.useEffect(() => {
    if (isCommandPaletteOpen) {
      setQuery('');
      setView('all');
    }
  }, [isCommandPaletteOpen]);

  const { commands, settingsEntries, handleOpenProject } = useCommandPaletteEntries(isCommandPaletteOpen, isMobile, close);
  const {
    projects, projectLabelForDirectory, branchForSession,
    scoredSessions, scoredArchivedSessions, handleOpenSession,
    messageSearch, messageHits, loadMoreMessages, handleOpenMessage,
    archivedMessageSearch, archivedMessageHits, moreArchivedMessages, loadMoreArchivedMessages,
    messageContentBlocksGlobalEmpty, messageUnavailableStatus, messageIndexing, noMessageHits,
  } = useCommandPaletteConversations({ isCommandPaletteOpen, liveTrimmed, debouncedQuery, view, close });
  const { openFiles, scoredFiles, isFileSearchStale, handleOpenFile } = useCommandPaletteFiles(isCommandPaletteOpen, trimmedQuery, close);

  const scoredCommands = React.useMemo(() => {
    if (!hasQuery) {
      return commands.filter((item) => !item.secondary).map((item) => ({ item, score: 0, ranges: NO_RANGES }));
    }
    const candidates = commands.filter((item) => matchesWordStarts(item.searchText, liveTrimmed));
    const byKeywords = commands.filter((item) => item.keywords
      && !matchesWordStarts(item.searchText, liveTrimmed)
      && matchesWordStarts(`${item.searchText} ${item.keywords}`, liveTrimmed));
    return [
      ...rankBySubsequence(candidates, liveTrimmed, (c) => c.searchText),
      ...rankBySubsequence(byKeywords, liveTrimmed, (c) => `${c.searchText} ${c.keywords}`),
    ].slice(0, 7);
  }, [commands, liveTrimmed, hasQuery]);

  const scoredSettings = React.useMemo(() => {
    if (!hasQuery) return [];
    const candidates = settingsEntries.filter((item) => matchesWordStarts(item.searchText, liveTrimmed));
    return rankBySubsequence(candidates, liveTrimmed, (c) => c.searchText, { limit: 7 });
  }, [settingsEntries, liveTrimmed, hasQuery]);

  const scoredProjects = React.useMemo(() => {
    if (!hasQuery) return [];
    const projectEntries = projects.map((project) => ({
      ...project,
      displayName: project.label || project.path.split('/').pop() || project.path,
      searchText: `${project.label || ''} ${project.path}`,
    }));
    const candidates = projectEntries.filter((project) => matchesWordStarts(project.searchText, liveTrimmed));
    return rankBySubsequence(candidates, liveTrimmed, (p) => p.searchText, { limit: 7 }).map(({ item, score, ranges }) => ({ item, score, ...projectRowMatchRanges(item, ranges) }));
  }, [projects, liveTrimmed, hasQuery]);

  const visibleFiles = hasQuery ? scoredFiles : [];
  const visibleProjects = hasQuery ? scoredProjects : [];

  const visibleOpenFiles = hasQuery ? [] : openFiles;

  const groupOrder = React.useMemo<('openFiles' | 'commands' | 'settings' | 'sessions' | 'files' | 'projects' | 'messages')[]>(() => {
    if (!hasQuery) return ['openFiles', 'sessions', 'commands'];
    const best = (arr: { score: number }[]): number => arr.reduce((top, entry) => Math.max(top, entry.score), Number.NEGATIVE_INFINITY);
    const groups: { key: 'commands' | 'settings' | 'sessions' | 'files' | 'projects'; score: number }[] = [
      { key: 'commands', score: best(scoredCommands) },
      { key: 'settings', score: best(scoredSettings) },
      { key: 'sessions', score: best(scoredSessions.length > 0 ? scoredSessions : scoredArchivedSessions) },
      { key: 'files', score: best(scoredFiles) },
      { key: 'projects', score: best(scoredProjects) },
    ];
    groups.sort((a, b) => b.score - a.score);
    return [...groups.map((g) => g.key), 'messages'];
  }, [hasQuery, scoredCommands, scoredSettings, scoredSessions, scoredArchivedSessions, scoredFiles, scoredProjects]);

  const shortcut = React.useCallback(
    (actionId: string) =>
      formatShortcutForDisplay(getEffectiveShortcutCombo(actionId, shortcutOverrides)),
    [shortcutOverrides],
  );

  const renderFileItem = (file: FileHit, keyPrefix: string, ranges: ReadonlyArray<MatchRange>) => {
    const { name, directory, nameRanges, directoryRanges } = fileRowMatchRanges(file.relativePath || file.name, ranges);
    return (
      <CommandItem
        key={`${keyPrefix}:${file.path}`}
        value={`${keyPrefix}:${file.path}`}
        onSelect={() => {
          void handleOpenFile(file.path);
        }}
      >
        <FileTypeIcon filePath={file.path} className="me-2 size-4 shrink-0" />
        <span className="shrink-0 truncate" aria-label={file.relativePath}>
          <Matched text={name} ranges={nameRanges} />
        </span>
        {directory ? <LeadingTruncated text={directory} ranges={directoryRanges} className="flex-1" /> : null}
      </CommandItem>
    );
  };

  const renderSessionItem = (session: Session, ranges: ReadonlyArray<MatchRange>, onSelect: (session: Session) => void) => {
    const title = session.title || t('commandPalette.session.untitled');
    const dir = resolveGlobalSessionDirectory(session);
    const branch = branchForSession(session.sessionId, dir);
    const projectLabel = projectLabelForDirectory(dir);
    return (
      <CommandItem key={session.sessionId} value={`session:${session.sessionId}`} onSelect={() => onSelect(session)}>
        <Icon name="chat-ai-3" className="me-2 h-4 w-4" />
        <span dir="auto" className="min-w-0 flex-1 truncate oc-ui-start-align"><Matched text={title} ranges={ranges} /></span>
        {projectLabel ? (
          <span dir="auto" className="max-w-[180px] shrink-0 truncate text-muted-foreground typography-meta">{projectLabel}</span>
        ) : null}
        {branch ? (
          <span className="inline-flex max-w-[160px] shrink-0 items-center gap-1 text-muted-foreground typography-meta">
            <Icon name="git-branch" className="h-3 w-3" />
            <span dir="ltr" className="truncate">{branch}</span>
          </span>
        ) : null}
      </CommandItem>
    );
  };

  return (
    <Dialog
      open={isCommandPaletteOpen}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && view === 'messages' && details.reason === 'escape-key') {
          details.cancel();
          leaveMessagesView();
          return;
        }
        setCommandPaletteOpen(nextOpen);
      }}
    >
      <DialogHeader className="sr-only">
        <DialogTitle>{t('commandPalette.title')}</DialogTitle>
        <DialogDescription>{t('commandPalette.description')}</DialogDescription>
      </DialogHeader>
      <DialogContent
        className="gap-0 overflow-hidden p-0 max-w-[min(720px,calc(100vw-2rem))]"
        layerClassName="items-start pt-[12vh]"
        showCloseButton={false}
      >
        <Command
          shouldFilter={false}
          className="[&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:!text-[0.6875rem] [&_[cmdk-group-heading]]:!leading-4 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group]]:px-2 [&_[cmdk-input-wrapper]_svg]:h-4 [&_[cmdk-input-wrapper]_svg]:w-4 [&_[cmdk-item]]:px-2 [&_[cmdk-item]]:py-1.5 [&_[cmdk-item]_svg]:h-4 [&_[cmdk-item]_svg]:w-4 [&_[cmdk-item]]:typography-meta"
        >
          <CommandInput
            ref={inputRef}
            value={query}
            onValueChange={setQuery}
            placeholder={view === 'messages' ? t('commandPalette.messages.placeholder') : t('commandPalette.input.placeholder')}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || view !== 'messages') return;
              if (event.key === 'Escape' || (event.key === 'Backspace' && query.length === 0)) {
                event.preventDefault();
                leaveMessagesView();
              }
            }}
          />
          {view === 'messages' ? (
            <div className="flex items-center border-b border-border px-2 py-1.5">
              <Button type="button" variant="ghost" size="xs" data-palette-messages-back onClick={leaveMessagesView}>
                <Icon name="arrow-left" className="h-3.5 w-3.5 rtl:rotate-180" />
                {t('search.omni.palette.back')}
              </Button>
            </div>
          ) : null}
          <div className={cn('min-h-0', view === 'messages' ? 'h-[min(403px,calc(60vh-37px))]' : 'h-[min(440px,60vh)]')}>
            <CommandList>
              {view === 'messages' ? (
                <>
                  {messageHits.map((hit) => (
                    <MessageHitItem key={`${hit.role}:${hit.id}`} hit={hit} projectLabel={projectLabelForDirectory(hit.directory)} onSelect={handleOpenMessage} />
                  ))}
                  {messageSearch.status === 'ready' && messageSearch.next ? (
                    <CommandItem value="message:load-more" onSelect={loadMoreMessages} disabled={messageSearch.loadingMore}>
                      <Icon name="more" className="me-2 h-4 w-4" />
                      <span className="truncate text-muted-foreground">{t('commandPalette.messages.loadMore')}</span>
                    </CommandItem>
                  ) : null}
                  {archivedMessageHits.length > 0 || moreArchivedMessages ? (
                    <CommandGroup heading={t('search.omni.result.archivedTag')}>
                      {archivedMessageHits.map((hit) => (
                        <MessageHitItem key={`${hit.role}:${hit.id}`} hit={hit} projectLabel={projectLabelForDirectory(hit.directory)} onSelect={handleOpenMessage} />
                      ))}
                      {moreArchivedMessages ? (
                        <CommandItem value="message:load-more-archived" onSelect={loadMoreArchivedMessages} disabled={archivedMessageSearch.status === 'ready' && archivedMessageSearch.loadingMore}>
                          <Icon name="more" className="me-2 h-4 w-4" />
                          <span className="truncate text-muted-foreground">{t('commandPalette.messages.loadMore')}</span>
                        </CommandItem>
                      ) : null}
                    </CommandGroup>
                  ) : null}
                  <div className="px-4 py-2 typography-meta text-muted-foreground" role="status">
                    {messageUnavailableStatus ?? (noMessageHits ? t('search.omni.empty') : null)}
                    {messageIndexing ? ` ${messageIndexing}` : null}
                  </div>
                </>
              ) : (
                <>
                  {messageContentBlocksGlobalEmpty ? null : <CommandEmpty>{t('commandPalette.empty.noResults')}</CommandEmpty>}

                  {groupOrder.map((groupKey) => {
                    if (groupKey === 'messages') {
                      const canShowAll = messageHits.length > 0 || archivedMessageHits.length > 0 || moreArchivedMessages || (messageSearch.status === 'ready' && messageSearch.next !== null);
                      if (!canShowAll && !messageUnavailableStatus && !messageIndexing) return null;
                      return (
                        <CommandGroup key="messages" heading={t('commandPalette.group.messages')}>
                          {[...messageHits, ...archivedMessageHits].map((hit) => (
                            <MessageHitItem key={`${hit.role}:${hit.id}`} hit={hit} projectLabel={projectLabelForDirectory(hit.directory)} onSelect={handleOpenMessage} />
                          ))}
                          {canShowAll ? (
                            <CommandItem value="message:show-all" onSelect={() => setView('messages')}>
                              <Icon name="search" className="me-2 h-4 w-4" />
                              <span className="truncate text-muted-foreground">{t('commandPalette.messages.showAll')}</span>
                            </CommandItem>
                          ) : null}
                          {messageUnavailableStatus || messageIndexing ? (
                            <div className="px-2 py-1 typography-meta text-muted-foreground" role="status">
                              {messageUnavailableStatus}
                              {messageIndexing ? ` ${messageIndexing}` : null}
                            </div>
                          ) : null}
                        </CommandGroup>
                      );
                    }
                    if (groupKey === 'openFiles' && visibleOpenFiles.length > 0) {
                      return (
                        <CommandGroup key="openFiles" heading={t('commandPalette.group.openFiles')}>
                          {visibleOpenFiles.map((file) => renderFileItem(file, 'open-file', NO_RANGES))}
                        </CommandGroup>
                      );
                    }
                    if (groupKey === 'commands' && scoredCommands.length > 0) {
                      return (
                        <CommandGroup key="commands" heading={t('commandPalette.group.commands')}>
                          {scoredCommands.map(({ item: cmd, ranges }) => (
                            <CommandItem key={cmd.id} value={cmd.id} onSelect={cmd.onSelect}>
                              {cmd.icon}
                              <span className="truncate"><Matched text={cmd.title} ranges={ranges} /></span>
                              {cmd.detail ? (
                                <span dir="auto" className="max-w-[180px] shrink-0 truncate text-muted-foreground typography-meta">{cmd.detail}</span>
                              ) : null}
                              {cmd.shortcutId ? (
                                <CommandShortcut>{shortcut(cmd.shortcutId)}</CommandShortcut>
                              ) : null}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      );
                    }
                    if (groupKey === 'settings' && scoredSettings.length > 0) {
                      return (
                        <CommandGroup key="settings" heading={t('commandPalette.group.settings')}>
                          {scoredSettings.map(({ item: cmd, ranges }) => (
                            <CommandItem key={cmd.id} value={cmd.id} onSelect={cmd.onSelect}>
                              {cmd.icon}
                              <span className="truncate"><Matched text={cmd.title} ranges={ranges} /></span>
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      );
                    }
                    if (groupKey === 'sessions') {
                      return (
                        <React.Fragment key="sessions">
                          {scoredSessions.length > 0 ? <CommandGroup heading={t('commandPalette.group.sessions')}>
                            {scoredSessions.map(({ item: session, ranges }) => renderSessionItem(session, ranges, handleOpenSession))}
                          </CommandGroup> : null}
                          {scoredArchivedSessions.length > 0 ? <CommandGroup heading={t('search.omni.result.archivedTag')}>
                            {scoredArchivedSessions.map(({ item: session, ranges }) => renderSessionItem(session, ranges, handleOpenSession))}
                          </CommandGroup> : null}
                        </React.Fragment>
                      );
                    }
                    if (groupKey === 'files' && visibleFiles.length > 0) {
                      return (
                        <CommandGroup key="files" heading={t('commandPalette.group.files')}>
                          {visibleFiles.map(({ item, ranges }) => renderFileItem(item, 'file', ranges))}
                        </CommandGroup>
                      );
                    }
                    if (groupKey === 'projects' && visibleProjects.length > 0) {
                      return (
                        <CommandGroup key="projects" heading={t('commandPalette.group.projects')}>
                          {visibleProjects.map(({ item: project, nameRanges, pathRanges }) => (
                            <CommandItem
                              key={`project:${project.id}`}
                              value={`project:${project.id}`}
                              onSelect={() => handleOpenProject(project.id, project.path)}
                            >
                              <Icon name="folder" className="me-2 h-4 w-4" />
                              <span className="shrink-0 truncate"><Matched text={project.displayName} ranges={nameRanges} /></span>
                              <LeadingTruncated text={project.path} ranges={pathRanges} className="flex-1" />
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      );
                    }
                    return null;
                  })}

                  {isFileSearchStale ? (
                    <div className="px-4 py-2 typography-meta text-muted-foreground">
                      {t('commandPalette.empty.searchingFiles')}
                    </div>
                  ) : null}
                </>
              )}
            </CommandList>
          </div>
          {isMobile ? null : (
            <div className="flex items-center gap-4 border-t border-border px-3 py-1.5 typography-micro text-muted-foreground" aria-hidden="true">
              <span><kbd className="font-sans">↑↓</kbd> {t('commandPalette.footer.navigate')}</span>
              <span><kbd className="font-sans">↵</kbd> {t('commandPalette.footer.open')}</span>
              <span><kbd className="font-sans">esc</kbd> {t('commandPalette.footer.close')}</span>
            </div>
          )}
        </Command>
      </DialogContent>
    </Dialog>
  );
};
