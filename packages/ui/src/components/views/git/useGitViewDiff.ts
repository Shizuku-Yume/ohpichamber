import React from 'react';
import { useGitStore } from '@/stores/useGitStore';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useUIStore, type PendingDiffScope } from '@/stores/useUIStore';
import { useWalkthroughStore } from '@/stores/useWalkthroughStore';
import { useReviewFlowStart } from '@/components/session/useReviewFlowStart';
import { useCanonicalTurnDiff } from '@/hooks/useCanonicalTurnDiff';
import { useSessionMessagesSelector, useSessionStatus } from '@/sync/sync-context';
import { useDiffViewEditor } from '../diffView/useDiffViewEditor';
import { useUnifiedGitPanel } from './useUnifiedGitPanel';
import type { DiffData } from '../diffView/types';
import type { WalkthroughTarget } from '@/lib/walkthrough/types';
import { useGitWorkingChanges } from './useGitWorkingChanges';
import type { GitViewRepository } from './useGitViewRepository';

interface GitViewDiffOptions {
 view: GitViewRepository;
 isActive: boolean;
 diffScope: PendingDiffScope | null;
 onDiffScopeChange?: (scope: PendingDiffScope) => void;
 targetFilePath: string | null;
}

export function useGitViewDiff({ view, isActive, diffScope, onDiffScopeChange, targetFilePath }: GitViewDiffOptions) {
 const { currentDirectory, gitDirectory, panelDirectory, currentSessionId, repository, status, setDiff } = view;
 const { git, files } = useRuntimeAPIs();

 const isMobile = useUIStore((state) => state.isMobile);
 const openContextDiff = useUIStore((state) => state.openContextDiff);
 const openContextPanelTab = useUIStore((state) => state.openContextPanelTab);
 const openContextFileAtLine = useUIStore((state) => state.openContextFileAtLine);
 const diffLayoutPreference = useUIStore((state) => state.diffLayoutPreference);
 const setDiffLayoutForAllFiles = useUIStore((state) => state.setDiffLayoutForAllFiles);
 const diffWrapLines = useUIStore((state) => state.diffWrapLines);
 const setDiffWrapLines = useUIStore((state) => state.setDiffWrapLines);
 const diffHideWhitespace = useUIStore((state) => state.diffHideWhitespace);
 const setDiffHideWhitespace = useUIStore((state) => state.setDiffHideWhitespace);
 const requestWalkthroughTarget = useWalkthroughStore((state) => state.requestTarget);

 const navigateToDiff = useUIStore((state) => state.navigateToDiff);

 const panel = useUnifiedGitPanel({ isActive, isMobile, diffScope, onDiffScopeChange, targetFilePath });
 const { activeScope, expandedWorkingKeys, setExpandedWorkingKeys } = panel;

 const diffFileLayout = useUIStore((state) => state.diffFileLayout);
 const getWorkingLayoutForFile = React.useCallback((path: string): 'inline' | 'side-by-side' => (
  diffFileLayout[path] ?? (diffLayoutPreference === 'side-by-side' ? 'side-by-side' : 'inline')
 ), [diffFileLayout, diffLayoutPreference]);

 const [reviewDialogOpen, setReviewDialogOpen] = React.useState(false);
 const closeReviewDialog = React.useCallback(() => setReviewDialogOpen(false), []);
 const { submitting: reviewFlowSubmitting, start: handleStartReviewFlow } = useReviewFlowStart(
  currentSessionId,
  currentDirectory ?? null,
  closeReviewDialog,
 );
 const selectLastTurnId = React.useCallback((messages: readonly { turnId: string }[]): string | undefined => messages.at(-1)?.turnId, []);
 const latestTurnId = useSessionMessagesSelector(currentSessionId ?? '', currentDirectory ?? undefined, selectLastTurnId);
 const latestTurnStatus = useSessionStatus(currentSessionId ?? '', currentDirectory ?? undefined);
 const latestTurnRead = useCanonicalTurnDiff(currentSessionId, latestTurnId, {
  enabled: isActive && activeScope === 'working' && Boolean(currentSessionId),
  refetchSignal: latestTurnStatus ?? 'unknown',
  mutable: latestTurnStatus !== 'idle',
 });
 const lastTurnCount = latestTurnRead.diff?.state === 'ready'
  ? latestTurnRead.diff.files.length
  : latestTurnRead.diff?.state === 'empty'
   ? 0
   : null;
 const workingTreeRevision = useGitStore((state) => (
  gitDirectory ? state.directories.get(gitDirectory)?.indexRevision ?? 0 : 0
 ));
 const [, setComparisonRetryRevision] = React.useState(0);
 const {
  handleHeaderLayoutChange,
  openingEditorFilePath,
  handleOpenInEditor: openEditorAtWorking,
 } = useDiffViewEditor({
  setDiffLayoutForAllFiles,
  rootDirectory: currentDirectory,
  effectiveDirectory: gitDirectory ?? currentDirectory,
  git,
  activeDiffStaged: false,
  setDiff,
  files,
  openContextFileAtLine,
  setComparisonRetryRevision,
 });

 // Context-panel tabs are keyed by the project root, not by the repository
 // being diffed: the diff surface resolves the selected nested repository on
 // its own, so opening the tab under `gitDirectory` would park it under a key
 // the panel never displays.
 const handleViewChangeDiff = React.useCallback((path: string, staged: boolean) => {
  if (panelDirectory && !isMobile) {
   openContextDiff(panelDirectory, path, staged);
   return;
  }
  navigateToDiff(path, staged);
 }, [panelDirectory, isMobile, navigateToDiff, openContextDiff]);

 const changes = useGitWorkingChanges({
  repository, status, surface: 'desktop', visible: isActive, onViewDiff: handleViewChangeDiff,
 });
 const { stagedChangeEntries, unstagedChangeEntries } = changes;

 const handleToggleExpandAllWorking = React.useCallback(() => {
  if (expandedWorkingKeys.size > 0) {
   setExpandedWorkingKeys(new Set());
   return;
  }
  const allKeys = new Set<string>();
  for (const file of stagedChangeEntries) allKeys.add(`staged:${file.path}`);
  for (const file of unstagedChangeEntries) allKeys.add(`unstaged:${file.path}`);
  setExpandedWorkingKeys(allKeys);
 }, [expandedWorkingKeys.size, setExpandedWorkingKeys, stagedChangeEntries, unstagedChangeEntries]);

 const openWorkingWalkthrough = React.useCallback(() => {
  const directory = gitDirectory ?? currentDirectory ?? '';
  if (!directory) return;
  const target: WalkthroughTarget = {
   source: { kind: 'working-tree', scope: 'all' },
  };
  requestWalkthroughTarget(directory, target);
  openContextPanelTab(panelDirectory ?? directory, { mode: 'walkthrough', targetDirectory: null });
 }, [currentDirectory, gitDirectory, openContextPanelTab, panelDirectory, requestWalkthroughTarget]);

 const handleOpenWorkingFileInEditor = React.useCallback((filePath: string, diffData: DiffData | null, _staged: boolean) => {
  void openEditorAtWorking(filePath, diffData);
 }, [openEditorAtWorking]);

 const effectiveDiffLayout: 'inline' | 'side-by-side' = diffLayoutPreference === 'side-by-side' ? 'side-by-side' : 'inline';

 return {
  panel, changes, isMobile, lastTurnCount, openContextPanelTab, getWorkingLayoutForFile,
  diffWrapLines, setDiffWrapLines, diffHideWhitespace, setDiffHideWhitespace, effectiveDiffLayout,
  workingTreeRevision, handleHeaderLayoutChange, openingEditorFilePath, handleOpenWorkingFileInEditor,
  reviewDialogOpen, setReviewDialogOpen, reviewFlowSubmitting, handleStartReviewFlow, openWorkingWalkthrough,
  handleToggleExpandAllWorking,
 };
}
