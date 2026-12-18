import React from 'react';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { MultiFileDiffEntry } from '../diffView/MultiFileDiffEntry';
import { GitDiffFindBar } from './GitDiffFindBar';
import { useWorkingFocus } from './useWorkingFocus';
import { useStableHandler } from '@/components/chat/composer/input/useStableHandler';
import { useIntersectionRows } from '@/hooks/useIntersectionRows';
import { toFileEntry, useWorkingDiffNavigation, type WorkingEntryFindProps } from './useWorkingDiffNavigation';
import type { WorkingFocusRequest } from './useUnifiedGitPanel';
import type { DiffData, FileEntry } from '../diffView/types';
import type { GitStatus } from '@/lib/api/types';
import { ChangesPanel, type ChangesGroupConfig } from './ChangesPanel';
import { GitSidebarColumn } from './GitSidebarColumn';
import { DelegatedTooltip } from '@/components/ui/row-tooltip';
import { useSettledFlag } from '@/hooks/useSettledFlag';
import { ProgressiveRows } from './ProgressiveRows';
import type { DiffCommentOrigin } from '@/lib/diffCommentOrigin';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const WORKING_ORIGIN: DiffCommentOrigin = { kind: 'working-tree' };
const STAGED_ORIGIN: DiffCommentOrigin = { kind: 'working-tree', staged: true };

const StageActionButton: React.FC<{
  symbol: '+' | '-';
  label: string;
  tooltip: string;
  onClick: () => void;
}> = ({ symbol, label, tooltip, onClick }) => (
  <Button variant={null} size="icon"
    type="button"
    onClick={(event) => {
      event.stopPropagation();
      onClick();
    }}
    aria-label={label}
    data-row-tooltip={tooltip}
    className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-interactive-hover hover:text-foreground"
  >
    <Icon name={symbol === '+' ? 'add' : 'subtract'} className="size-3.5" />
  </Button>
);

export type WorkingEntrySelection = {
  groupId: 'staged' | 'unstaged';
  path: string;
};

export type WorkingChangesGroupConfig = ChangesGroupConfig & { id: WorkingEntrySelection['groupId'] };

interface UnifiedWorkingChangesBodyProps {
  directory: string;
  visible: boolean;
  isWide: boolean;
  groups: WorkingChangesGroupConfig[];
  diffStats: GitStatus['diffStats'];
  revertingPaths: Set<string>;
  isRevertingAll: boolean;
  hasPendingIndexMutation: boolean;
  onRevertAll: (paths: string[]) => Promise<void> | void;
  onRevertDirectory: (paths: string[]) => Promise<void> | void;
  getLayoutForFile: (path: string) => 'inline' | 'side-by-side';
  diffWrapLines: boolean;
  diffHideWhitespace: boolean;
  workingTreeRevision: number;
  fileRefreshNonce: ReadonlyMap<string, number>;
  focusRequest: WorkingFocusRequest | null;
  expandedKeys: Set<string>;
  onToggleExpandedKey: (key: string, expanded: boolean) => void;
  selectedEntry: WorkingEntrySelection | null;
  onSelectEntry: (selection: WorkingEntrySelection) => void;
  openingEditorFilePath: string | null;
  onOpenInEditor: (filePath: string, diffData: DiffData | null, staged: boolean) => void;
  commitSlot: React.ReactNode;
}

const makeEntryKey = (groupId: string, path: string): string => `${groupId}:${path}`;

type WorkingGroupId = WorkingEntrySelection['groupId'];
type WorkingRowActions = {
  setExpanded: (groupId: WorkingGroupId, path: string, expanded: boolean) => void;
  openInEditor: (path: string, diffData: DiffData | null, staged: boolean) => void;
  applyFileAction: (groupId: WorkingGroupId, path: string) => void;
  revertFile: (groupId: WorkingGroupId, path: string) => void;
};

type WorkingChangeRowProps = {
  groupId: WorkingGroupId;
  directory: string;
  visible: boolean;
  layout: 'inline' | 'side-by-side';
  wrapLines: boolean;
  hideWhitespace: boolean;
  isExpanded: boolean;
  isOpeningInEditor: boolean;
  contentRevision: number;
  actionSymbol: '+' | '-';
  actionLabel: string;
  showRevert: boolean;
  isReverting: boolean;
  registerSectionRef: (path: string, node: HTMLElement | null) => void;
  observeRow: ReturnType<typeof useIntersectionRows>;
  initiallyNear: boolean;
  actions: WorkingRowActions;
} & WorkingEntryFindProps & FileEntry;

const noopSelect = () => {};
const noopRegisterSection = () => {};

const WorkingChangeRow = React.memo<WorkingChangeRowProps>(({
  groupId, directory, visible, layout, wrapLines, hideWhitespace, isExpanded, isOpeningInEditor,
  contentRevision, actionSymbol, actionLabel, showRevert, isReverting, registerSectionRef,
  observeRow, initiallyNear, actions, registerViewerRef, onFindWordRequest, onFullContextChange, findReveal, ...file
}) => {
  const { t } = useI18n();
  const staged = groupId === 'staged';
  const path = file.path;
  const [near, setNear] = React.useState(initiallyNear);
  const [focused, setFocused] = React.useState(false);
  const [keepEntry, setKeepEntry] = React.useState(false);
  const [pressed, setPressed] = React.useState(false);
  const [everExpanded, setEverExpanded] = React.useState(isExpanded);
  if (isExpanded && !everExpanded) setEverExpanded(true);
  const focusHeaderOnMount = React.useRef(false);
  const retentionRef = React.useCallback((keep: boolean | null) => {
    if (keep !== null) setKeepEntry(keep);
  }, []);
  const headerRef = React.useCallback((node: HTMLDivElement | null) => {
    if (!node || !focusHeaderOnMount.current) return;
    focusHeaderOnMount.current = false;
    node.focus({ preventScroll: true });
  }, []);
  const setRow = React.useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    registerSectionRef(path, node);
    const unobserve = observeRow(node, setNear);
    return () => {
      registerSectionRef(path, null);
      unobserve();
    };
  }, [observeRow, path, registerSectionRef]);
  const onExpandedChange = React.useCallback((_path: string, expanded: boolean) => actions.setExpanded(groupId, path, expanded), [actions, groupId, path]);
  const onOpenInEditor = React.useCallback((filePath: string, data: DiffData | null) => actions.openInEditor(filePath, data, staged), [actions, staged]);
  const live = !pressed && (everExpanded || near || focused || keepEntry);
  const expandFromPlaceholder = () => {
    focusHeaderOnMount.current = true;
    actions.setExpanded(groupId, path, true);
  };

  return (
    <div
      ref={setRow}
      className="scroll-mt-9"
      data-working-path={path}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {live ? (
        <MultiFileDiffEntry
          visible={visible}
          directory={directory}
          file={file}
          layout={layout}
          wrapLines={wrapLines}
          hideWhitespace={hideWhitespace}
          isSelected={false}
          isExpanded={isExpanded}
          isMounted={isExpanded}
          onSelect={noopSelect}
          onExpandedChange={onExpandedChange}
          retentionRef={retentionRef}
          headerRef={headerRef}
          registerSectionRef={noopRegisterSection}
          showOpenInEditorAction
          isOpeningInEditor={isOpeningInEditor}
          onOpenInEditor={onOpenInEditor}
          staged={staged}
          commentOrigin={staged ? STAGED_ORIGIN : WORKING_ORIGIN}
          hunkActionsEnabled
          contentRevision={contentRevision}
          registerViewerRef={registerViewerRef}
          onFindWordRequest={onFindWordRequest}
          onFullContextChange={onFullContextChange}
          findReveal={findReveal}
          leadingAction={
            <StageActionButton
              symbol={actionSymbol}
              label={actionLabel}
              tooltip={t(actionSymbol === '+' ? 'contextTooltips.git.stageFile' : 'contextTooltips.git.unstageFile')}
              onClick={() => actions.applyFileAction(groupId, path)}
            />
          }
          extraFileActions={
            showRevert ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={isReverting}
                    onClick={(e) => {
                      e.stopPropagation();
                      actions.revertFile(groupId, path);
                    }}
                    aria-label={t('gitView.changes.revertFileAria', { path })}
                    className="size-6 shrink-0 text-muted-foreground hover:bg-interactive-hover hover:text-[var(--status-error)]"
                  >
                    <Icon name={isReverting ? 'loader-4' : 'arrow-go-back'} className={cn('size-3.5', isReverting && 'animate-spin')} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={6}>{t('gitView.changes.revertFileConfirm')}</TooltipContent>
              </Tooltip>
            ) : null
          }
        />
      ) : (
        <div
          role="button"
          tabIndex={0}
          aria-expanded={false}
          onFocus={() => { focusHeaderOnMount.current = true; }}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            setPressed(true);
          }}
          onPointerUp={(event) => {
            if (event.button !== 0 || !event.isPrimary || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            setPressed(false);
            const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
            if (event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom) return;
            expandFromPlaceholder();
          }}
          onPointerCancel={() => setPressed(false)}
          onLostPointerCapture={() => setPressed(false)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (event.detail === 0) expandFromPlaceholder();
          }}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            expandFromPlaceholder();
          }}
          className="flex min-h-8 w-full min-w-0 items-center gap-2 px-3 py-1.5 text-muted-foreground"
        >
          <span aria-hidden className="size-6 shrink-0" />
          <span dir="auto" className="min-w-0 flex-1 truncate typography-ui-label">{path}</span>
        </div>
      )}
    </div>
  );
});

export const UnifiedWorkingChangesBody: React.FC<UnifiedWorkingChangesBodyProps> = ({
  directory,
  visible,
  isWide,
  groups,
  diffStats,
  revertingPaths,
  isRevertingAll,
  hasPendingIndexMutation,
  onRevertAll,
  onRevertDirectory,
  getLayoutForFile,
  diffWrapLines,
  diffHideWhitespace,
  workingTreeRevision,
  fileRefreshNonce,
  focusRequest,
  expandedKeys,
  onToggleExpandedKey,
  selectedEntry,
  onSelectEntry,
  openingEditorFilePath,
  onOpenInEditor,
  commitSlot,
}) => {
  const { t } = useI18n();
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() => new Set());
  const confirmDialog = useConfirmDialog();

  const sidebarGroups = React.useMemo(() => groups.map((group) => ({
    ...group,
    onViewDiff: (path: string) => onSelectEntry({ groupId: group.id, path }),
  })), [groups, onSelectEntry]);

  const visibleGroups = React.useMemo(
    () => groups.filter((group) => group.entries.length > 0),
    [groups],
  );

  const resolvedSelection = React.useMemo<WorkingEntrySelection | null>(() => {
    if (selectedEntry) {
      const group = visibleGroups.find((g) => g.id === selectedEntry.groupId);
      if (group?.entries.some((f) => f.path === selectedEntry.path)) {
        return selectedEntry;
      }
      const otherGroup = visibleGroups.find((g) => g.entries.some((f) => f.path === selectedEntry.path));
      if (otherGroup) {
        return { groupId: otherGroup.id, path: selectedEntry.path };
      }
    }
    const firstGroup = visibleGroups[0];
    const firstFile = firstGroup?.entries[0];
    if (!firstGroup || !firstFile) return null;
    return { groupId: firstGroup.id, path: firstFile.path };
  }, [selectedEntry, visibleGroups]);

  const toggleGroup = React.useCallback((groupId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  const requestRevertFile = React.useCallback(async (group: ChangesGroupConfig, path: string) => {
    const confirmed = await confirmDialog.confirm({
      title: t('gitView.changes.revertFileDialogTitle'),
      message: t('gitView.changes.revertFileDescription', { path }),
      action: t('gitView.changes.revertFileConfirm'),
      destructive: true,
    });
    if (confirmed) group.onRevertFile(path);
  }, [confirmDialog, t]);

  const requestRevertAll = React.useCallback(async () => {
    const allPaths = Array.from(new Set(visibleGroups.flatMap((g) => g.entries.map((f) => f.path))));
    if (allPaths.length === 0) return;
    const confirmed = await confirmDialog.confirm({
      title: t('gitView.changes.revertAllDialogTitle'),
      message: allPaths.length === 1
        ? t('gitView.changes.revertAllDescriptionSingle', { count: 1 })
        : t('gitView.changes.revertAllDescriptionPlural', { count: allPaths.length }),
      action: t('gitView.changes.revertAll'),
      destructive: true,
    });
    if (confirmed) await onRevertAll(allPaths);
  }, [confirmDialog, onRevertAll, t, visibleGroups]);

  const revealGroup = React.useCallback((groupId: string) => {
    setCollapsedGroups((prev) => {
      if (!prev.has(groupId)) return prev;
      const next = new Set(prev);
      next.delete(groupId);
      return next;
    });
  }, []);
  const expandKey = React.useCallback((key: string) => onToggleExpandedKey(key, true), [onToggleExpandedKey]);
  const { registerSectionRef, focus, revealEntry, cancel } = useWorkingFocus({
    focusRequest,
    groups: visibleGroups,
    directory,
    revealGroup,
    expand: expandKey,
    select: onSelectEntry,
  });
  const contentRevisionOf = (path: string) => workingTreeRevision + (fileRefreshNonce.get(path) ?? 0);
  const noopRegisterRef = React.useCallback(() => { }, []);
  const findRootRef = React.useRef<HTMLDivElement | null>(null);
  const { diffFind, findFocusNonce, findPropsFor } = useWorkingDiffNavigation({
    directory,
    visible,
    groups: visibleGroups,
    diffStats,
    getLayoutForFile,
    diffHideWhitespace,
    workingTreeRevision,
    fileRefreshNonce,
    currentEntry: isWide ? resolvedSelection : selectedEntry,
    focus,
    expandEntry: revealEntry,
    cancelScrollHold: cancel,
    rootRef: findRootRef,
  });

  const narrowScroller = React.useRef<HTMLElement | null>(null);
  const windowRows = !isWide && Boolean(globalThis.IntersectionObserver);
  const observeRow = useIntersectionRows(narrowScroller, visible && windowRows, 400);
  const latest = useStableHandler(() => ({ groups, onToggleExpandedKey, onSelectEntry, onOpenInEditor, requestRevertFile }));
  const rowActions = React.useMemo<WorkingRowActions>(() => ({
    setExpanded: (groupId, path, expanded) => {
      latest().onToggleExpandedKey(makeEntryKey(groupId, path), expanded);
      if (expanded) latest().onSelectEntry({ groupId, path });
    },
    openInEditor: (path, data, staged) => latest().onOpenInEditor(path, data, staged),
    applyFileAction: (id, path) => latest().groups.find((group) => group.id === id)?.onActionFile(path),
    revertFile: (id, path) => {
      const group = latest().groups.find((item) => item.id === id);
      if (group) void latest().requestRevertFile(group, path);
    },
  }), [latest]);

  const wideSettled = useSettledFlag(isWide);
  const wideDiffRef = React.useRef<HTMLDivElement | null>(null);
  const narrowListRef = React.useRef<HTMLDivElement | null>(null);

  const renderGroupHeader = (group: ChangesGroupConfig) => {
    const isCollapsed = collapsedGroups.has(group.id);
    const paths = group.entries.map((entry) => entry.path);
    return (
      <div className="flex h-8 items-center gap-1.5 px-2.5 select-none">
        <StageActionButton
          symbol={group.actionSymbol}
          label={group.actionAllLabel}
          tooltip={group.actionAllLabel}
          onClick={() => group.onActionAll(paths)}
        />
        <button
          type="button"
          onClick={() => toggleGroup(group.id)}
          className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 text-start hover:bg-interactive-hover"
        >
          <span className="typography-ui-label font-semibold text-foreground">{group.title}</span>
          <span className="typography-micro tabular-nums text-muted-foreground">{group.entries.length}</span>
          <Icon
            name={isCollapsed ? 'arrow-right-s' : 'arrow-down-s'}
            className="size-3.5 text-muted-foreground"
          />
        </button>
      </div>
    );
  };

  const renderRevertAllButton = () => {
    const hasUnstaged = visibleGroups.some((g) => g.showRevertActions !== false && g.entries.length > 0);
    if (!hasUnstaged) return null;
    return (
      <div className="flex justify-end px-3 pt-2 pb-1">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={isRevertingAll}
          onClick={() => void requestRevertAll()}
          className="gap-1.5 text-[var(--status-error)] hover:bg-[var(--status-error-background)] hover:text-[var(--status-error)]"
        >
          <Icon name={isRevertingAll ? 'loader-4' : 'arrow-go-back'} className={cn('size-3.5', isRevertingAll && 'animate-spin')} />
          {t('gitView.changes.revertAll')}
        </Button>
      </div>
    );
  };

  const activeGroup = resolvedSelection
    ? visibleGroups.find((g) => g.id === resolvedSelection.groupId) ?? null
    : null;
  const activeRawFile = activeGroup && resolvedSelection
    ? activeGroup.entries.find((f) => f.path === resolvedSelection.path) ?? null
    : null;
  const activeFileEntry = activeGroup && activeRawFile
    ? toFileEntry(activeRawFile, activeGroup.statsScope, diffStats)
    : null;
  const activeIsStaged = activeGroup?.statsScope === 'staged';

  const wideBody = (
    <div className="flex min-h-0 flex-1 overflow-hidden" aria-busy={hasPendingIndexMutation || undefined}>
      <GitSidebarColumn>
        <div className="min-h-0 flex-1 overflow-hidden ps-1.5 pt-1">
          <ChangesPanel
            groups={sidebarGroups}
            diffStats={diffStats}
            revertingPaths={revertingPaths}
            isRevertingAll={isRevertingAll}
            onRevertAll={onRevertAll}
            onRevertDirectory={onRevertDirectory}
            memoryKey={`changes:${getRuntimeKey()}:${directory}`}
            memoryReady
            selectedKey={resolvedSelection ? `${resolvedSelection.groupId}:${resolvedSelection.path}` : null}
            alwaysTree
            headerBackgroundClassName="bg-background"
            scrollSurface="var(--background)"
          />
        </div>
        <div className="shrink-0 border-t border-edge-muted bg-background px-3">
          {commitSlot}
        </div>
      </GitSidebarColumn>

      <div ref={wideDiffRef} className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <DelegatedTooltip containerRef={wideDiffRef} sideOffset={6} />
        {activeFileEntry && activeGroup ? (
          <ScrollableOverlay outerClassName="flex-1 min-h-0" disableHorizontal preventOverscroll data-diff-virtual-root>
            <div data-diff-virtual-content>
              <MultiFileDiffEntry
                key={`${activeGroup.id}:${activeFileEntry.path}`}
                visible={visible}
                directory={directory}
                file={activeFileEntry}
                layout={getLayoutForFile(activeFileEntry.path)}
                wrapLines={diffWrapLines}
                hideWhitespace={diffHideWhitespace}
                isSelected={false}
                isExpanded
                isMounted={wideSettled}
                hideExpandChevron
                onSelect={() => { }}
                onExpandedChange={() => { }}
                registerSectionRef={noopRegisterRef}
                showOpenInEditorAction
                isOpeningInEditor={openingEditorFilePath === activeFileEntry.path}
                onOpenInEditor={(path, data) => onOpenInEditor(path, data, activeIsStaged)}
                staged={activeIsStaged}
                commentOrigin={activeIsStaged ? STAGED_ORIGIN : WORKING_ORIGIN}
                hunkActionsEnabled
                contentRevision={contentRevisionOf(activeFileEntry.path)}
                {...findPropsFor(activeGroup.id, activeFileEntry.path)}
                leadingAction={
                  <StageActionButton
                    symbol={activeGroup.actionSymbol}
                    label={activeGroup.getActionLabel(activeFileEntry.path)}
                    tooltip={t(activeGroup.actionSymbol === '+' ? 'contextTooltips.git.stageFile' : 'contextTooltips.git.unstageFile')}
                    onClick={() => activeGroup.onActionFile(activeFileEntry.path)}
                  />
                }
                extraFileActions={
                  activeGroup.showRevertActions !== false ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button variant={null} size="icon"
                          type="button"
                          disabled={revertingPaths.has(activeFileEntry.path)}
                          onClick={(e) => {
                            e.stopPropagation();
                            void requestRevertFile(activeGroup, activeFileEntry.path);
                          }}
                          aria-label={t('gitView.changes.revertFileAria', { path: activeFileEntry.path })}
                          className="disabled:pointer-events-auto disabled:opacity-100 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-interactive-hover hover:text-[var(--status-error)]"
                        >
                          <Icon
                            name={revertingPaths.has(activeFileEntry.path) ? 'loader-4' : 'arrow-go-back'}
                            className={cn('size-3.5', revertingPaths.has(activeFileEntry.path) && 'animate-spin')}
                          />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={6}>{t('gitView.changes.revertFileConfirm')}</TooltipContent>
                    </Tooltip>
                  ) : null
                }
              />
            </div>
          </ScrollableOverlay>
        ) : null}
      </div>
    </div>
  );

  let expandedRows = 0;
  let rowIndex = 0;
  for (const group of visibleGroups) {
    if (collapsedGroups.has(group.id)) continue;
    for (const file of group.entries) {
      rowIndex += 1;
      if (expandedKeys.has(makeEntryKey(group.id, file.path))) expandedRows = rowIndex;
    }
  }

  const narrowBody = (
    <div ref={narrowListRef} className="flex min-h-0 flex-1 flex-col overflow-hidden" aria-busy={hasPendingIndexMutation || undefined}>
      <DelegatedTooltip containerRef={narrowListRef} sideOffset={6} />
      <ScrollableOverlay
        ref={narrowScroller}
        outerClassName="flex-1 min-h-0"
        className="pb-3"
        disableHorizontal
        preventOverscroll
        data-diff-virtual-root
      >
        <div data-diff-virtual-content>
          <div aria-hidden className="h-1" />
          <ProgressiveRows minimum={expandedRows}>{(limit) => {
            let rowBudget = limit;
            let shownRows = 0;
            return visibleGroups.map((group) => {
              const isCollapsed = collapsedGroups.has(group.id);
              const shownEntries = isCollapsed ? [] : group.entries.slice(0, Math.max(0, rowBudget));
              rowBudget -= shownEntries.length;
              const showRevert = group.showRevertActions !== false;

              return (
                <div key={group.id} className="mb-1">
                  {renderGroupHeader(group)}
                  {!isCollapsed && (
                    <div className="flex flex-col">
                      {shownEntries.map((file) => {
                        const entryKey = makeEntryKey(group.id, file.path);
                        shownRows += 1;
                        return (
                          <WorkingChangeRow
                            key={entryKey}
                            groupId={group.id}
                            visible={visible}
                            directory={directory}
                            {...toFileEntry(file, group.statsScope, diffStats)}
                            layout={getLayoutForFile(file.path)}
                            wrapLines={diffWrapLines}
                            hideWhitespace={diffHideWhitespace}
                            isExpanded={expandedKeys.has(entryKey)}
                            isOpeningInEditor={openingEditorFilePath === file.path}
                            contentRevision={contentRevisionOf(file.path)}
                            actionSymbol={group.actionSymbol}
                            actionLabel={group.getActionLabel(file.path)}
                            showRevert={showRevert}
                            isReverting={revertingPaths.has(file.path)}
                            registerSectionRef={registerSectionRef[group.id]}
                            observeRow={observeRow}
                            initiallyNear={!windowRows || shownRows <= 40}
                            actions={rowActions}
                            {...findPropsFor(group.id, file.path)}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            });
          }}</ProgressiveRows>
          {renderRevertAllButton()}
        </div>
      </ScrollableOverlay>
      <div className="shrink-0 border-t border-edge-muted bg-background px-4">
        {commitSlot}
      </div>
    </div>
  );

  return (
    <>
      {confirmDialog.dialog}
      <div ref={findRootRef} data-find-surface="" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <GitDiffFindBar find={diffFind} focusNonce={findFocusNonce} />
        {isWide ? wideBody : narrowBody}
      </div>
    </>
  );
};
