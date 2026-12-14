import { LIST_ROUTE } from '@/hooks/useMobileChangesNavigation';
import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionMessagesSelector, useSessionMessagesResolved, useSessionStatus } from '@/sync/sync-context';
import { useCanonicalTurnDiff } from '@/hooks/useCanonicalTurnDiff';
import { useTurnFileRequestRouting, type TurnFileRouteTarget } from '@/hooks/useTurnFileRequestRouting';
import { useMobileChangedFileOpen, useTurnFileMissedDetection } from '@/hooks/useMobileChangedFileOpen';
import { adaptTurnDiff } from '@/components/views/turnDiffAdapter';
import { statusToGitCode } from '@/components/views/turnSnapshotDiff';
import { type GitComparisonFile } from '@/hooks/useGitComparison';
import { usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { normalizePath } from '@/lib/pathNormalization';
import type { MobileChangesRepository } from './useMobileChangesRepository';
import type { MobileChangesRouting } from './useMobileChangesRouting';
import type { MobileWorkingChanges } from './useMobileWorkingChanges';
import type { MobileDiffData } from './MobileDiffDetail';

interface TurnChangesOptions {
 repo: MobileChangesRepository;
 routing: MobileChangesRouting;
 changeEntries: MobileWorkingChanges['changeEntries'];
 visible: boolean;
 closing: boolean;
}

export function useMobileTurnChanges({ repo, routing, changeEntries, visible, closing }: TurnChangesOptions) {
 const { rootDirectory, currentDirectory, status, repository, selectNestedRepo } = repo;
 const { navigation, setNavigation, mode, route, ownerKey, ownerKeyRef, turnFileRequest, setTurnFileRequest } = routing;

 const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
 const selectedTurn = mode === 'turn' && navigation.ownerKey === ownerKey ? navigation : null;
 const turnSessionId = selectedTurn?.turnSessionId ?? currentSessionId;
 const turnDirectory = normalizePath(selectedTurn?.turnDirectory ?? null) ?? rootDirectory;
 const selectLastTurnId = React.useCallback((messages: readonly { turnId: string }[]): string | undefined => messages.at(-1)?.turnId, []);
 const transcriptLastTurnId = useSessionMessagesSelector(turnSessionId ?? '', turnDirectory || undefined, selectLastTurnId);
 const transcriptResolved = useSessionMessagesResolved(turnSessionId ?? '', turnDirectory || undefined);
 const turnSessionStatus = useSessionStatus(turnSessionId ?? '', turnDirectory || undefined);
 const pinnedTurnId = selectedTurn?.turnId;
 const targetTurnId = pinnedTurnId ?? transcriptLastTurnId;
 const turnDiffFinished = turnSessionStatus === 'idle' || (transcriptResolved && targetTurnId !== undefined && targetTurnId !== transcriptLastTurnId);
 const turnDiffMutable = !turnDiffFinished;
 const turnDiffRead = useCanonicalTurnDiff(turnSessionId, targetTurnId, {
  enabled: visible && mode === 'turn' && Boolean(turnSessionId),
  refetchSignal: turnSessionStatus ?? 'unknown',
  mutable: turnDiffMutable,
 });
 const adaptedTurnDiff = React.useMemo(() => adaptTurnDiff(turnDiffRead.diff), [turnDiffRead.diff]);
 const turnDiffState = turnDiffRead.state;
 const turnDiffError = turnDiffRead.error ?? (turnDiffRead.diff?.state === 'failed' ? turnDiffRead.diff.error ?? null : null);
 const retryTurnDiff = turnDiffRead.retry;
 const turnTargetMissing = !targetTurnId && (!turnSessionId || transcriptResolved || turnSessionStatus === 'idle' || turnSessionStatus === 'unavailable');
 const turnDiffSettled = turnTargetMissing || turnDiffState !== 'loading';
 const turnFiles = React.useMemo<GitComparisonFile[]>(() => adaptedTurnDiff.snapshots.map((snapshot) => ({
  path: snapshot.file ?? '',
  status: statusToGitCode(snapshot.status),
  insertions: snapshot.additions ?? 0,
  deletions: snapshot.deletions ?? 0,
  previousPath: snapshot.previousPath,
  patch: snapshot.patch,
 })), [adaptedTurnDiff]);
 const turnDiffData = React.useMemo(() => {
  const map = new Map<string, MobileDiffData>();
  for (const [path, data] of adaptedTurnDiff.diffDataByPath) {
   map.set(path, { original: data.original, modified: data.modified, isBinary: data.isBinary, fileDiff: data.fileDiff });
  }
  return map;
 }, [adaptedTurnDiff]);

 const clearTurnFileRequest = React.useCallback(() => setTurnFileRequest(null), [setTurnFileRequest]);
 const openTurnFileRoute = React.useCallback((target: TurnFileRouteTarget) => {
  setNavigation({
   ownerKey, mode: 'turn', route: { type: 'turn', path: target.path },
   turnId: target.turnId, turnSessionId: target.turnSessionId, turnDirectory: target.turnDirectory,
  });
 }, [ownerKey, setNavigation]);
 useTurnFileRequestRouting({
  turnFileRequest,
  visible,
  mode,
  routeType: route.type,
  navigationOwnerKey: navigation.ownerKey,
  ownerKey,
  pinnedTurnId,
  turnSessionId: selectedTurn?.turnSessionId,
  turnDiffSettled,
  turnDiff: turnDiffRead.diff,
  turnFiles,
  rootDirectory,
  turnDirectory,
  clearRequest: clearTurnFileRequest,
  openTurnFile: openTurnFileRoute,
 });

 const showWorkingList = React.useCallback(() => {
  setTurnFileRequest(null);
  setNavigation({ ownerKey: ownerKeyRef.current, mode: 'working', route: LIST_ROUTE });
 }, [ownerKeyRef, setNavigation, setTurnFileRequest]);
 const openWorkingDiffRoute = React.useCallback((path: string) => {
  setNavigation({ ownerKey: ownerKeyRef.current, mode: 'working', route: { type: 'diff', path, staged: false } });
 }, [ownerKeyRef, setNavigation]);
 const selectRepositoryForFile = React.useCallback((repository: string) => {
  usePullRequestSelectionStore.getState().clearChangesRepository(rootDirectory);
  selectNestedRepo(rootDirectory, repository);
 }, [rootDirectory, selectNestedRepo]);
 useTurnFileMissedDetection({
  request: turnFileRequest,
  visible,
  mode,
  routeType: route.type,
  navigationOwnerKey: navigation.ownerKey,
  ownerKey,
  turnDiffSettled,
  turnDiff: turnDiffRead.diff,
  turnFiles,
  rootDirectory,
  turnDirectory,
  statusReady: Boolean(status),
  currentDirectory,
  changeEntries,
  repositoryOptions: repository.repositoryOptions,
  selectRepository: selectRepositoryForFile,
  setRequest: setTurnFileRequest,
  openWorkingDiff: openWorkingDiffRoute,
 });
 useMobileChangedFileOpen({
  request: turnFileRequest,
  rootDirectory,
  visible: visible && !closing,
  clearRequest: clearTurnFileRequest,
  showWorkingList,
 });

 return { turnFiles, turnDiffData, turnDiffState, turnDiffError, turnDiffSettled, retryTurnDiff, adaptedTurnDiff };
}

export type MobileTurnChanges = ReturnType<typeof useMobileTurnChanges>;
