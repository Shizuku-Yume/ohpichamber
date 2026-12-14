import { LIST_ROUTE, type MobileChangesInitialDiff } from '@/hooks/useMobileChangesNavigation';
import { commitRequestRepository, commitRequestShown, type MobileChangesCommitRequest } from './mobileChangesCommitRequest';
import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { type TurnFileRequestState } from '@/hooks/useTurnFileRequestRouting';
import { usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { useGitStore } from '@/stores/useGitStore';

type ChangesMode = 'working' | 'turn' | 'branch' | 'commit' | 'pr';
type ChangesRoute =
 | { type: 'list' }
 | { type: 'diff'; path: string; staged: boolean }
 | { type: 'comparison'; path: string; sourceKey: string }
 | { type: 'turn'; path: string }
 | { type: 'walkthrough' };
interface ChangesNavigation {
 ownerKey: string;
 mode: ChangesMode;
 route: ChangesRoute;
 turnId?: string;
 turnSessionId?: string | null;
 turnDirectory?: string | null;
}

const handledCommitRequests = new WeakSet<MobileChangesCommitRequest>();

const takenTurnRequests = new WeakSet<MobileChangesInitialDiff>();

export function useMobileCommitRepository(rootDirectory: string, initialCommit?: MobileChangesCommitRequest | null) {
 React.useEffect(() => {
  if (!initialCommit || handledCommitRequests.has(initialCommit)) return;
  const target = commitRequestRepository(rootDirectory, initialCommit);
  if (!target) return;
  usePullRequestSelectionStore.getState().clearChangesRepository(rootDirectory);
  useGitStore.getState().selectNestedRepo(rootDirectory, target);
 }, [initialCommit, rootDirectory]);
}

interface RoutingOptions {
 rootDirectory: string;
 currentDirectory: string;
 visible: boolean;
 initialDiff?: MobileChangesInitialDiff | null;
 initialCommit?: MobileChangesCommitRequest | null;
}

export function useMobileChangesRouting({ rootDirectory, currentDirectory, visible, initialDiff, initialCommit }: RoutingOptions) {
 const runtimeKey = useGitStore((state) => state.runtimeKey);
 const ownerKey = JSON.stringify([runtimeKey, currentDirectory]);
 const ownerKeyRef = React.useRef(ownerKey);
 ownerKeyRef.current = ownerKey;
 const [navigation, setNavigation] = React.useState<ChangesNavigation>(() => {
  if (initialDiff?.scope === 'turn') {
   return takenTurnRequests.has(initialDiff)
    ? { ownerKey, mode: 'working', route: LIST_ROUTE }
    : { ownerKey, mode: 'turn', route: LIST_ROUTE, turnId: initialDiff.turnId, turnSessionId: initialDiff.sessionId, turnDirectory: initialDiff.directory };
  }
  return {
   ownerKey,
   mode: 'working',
   route: initialDiff?.path ? { type: 'diff', path: initialDiff.path, staged: initialDiff.staged } : LIST_ROUTE,
  };
 });
 const mode = navigation.ownerKey === ownerKey ? navigation.mode : 'working';
 const route = navigation.ownerKey === ownerKey ? navigation.route : LIST_ROUTE;
 const [turnFileRequest, setTurnFileRequest] = React.useState<TurnFileRequestState | null>(null);

 const [modeMenuOpen, setModeMenuOpen] = React.useState(false);
 const changeMode = React.useCallback((nextMode: ChangesMode) => {
  setTurnFileRequest(null);
  setNavigation({ ownerKey, mode: nextMode, route: LIST_ROUTE });
  setModeMenuOpen(false);
 }, [ownerKey]);
 const setRoute = React.useCallback((nextRoute: ChangesRoute) => {
  setNavigation((current) => current.ownerKey === ownerKey
   ? { ...current, route: nextRoute }
   : { ownerKey, mode: 'working', route: nextRoute });
 }, [ownerKey]);
 const returnToList = React.useCallback(() => {
  if (route.type === 'list') return false;
  setRoute(LIST_ROUTE);
  return true;
 }, [route.type, setRoute]);
 const walkthroughBackRef = React.useRef<(() => boolean) | null>(null);
 const registerWalkthroughBackHandler = React.useCallback((handler: (() => boolean) | null) => {
  walkthroughBackRef.current = handler;
 }, []);
 const goBack = React.useCallback(() => {
  if (route.type === 'walkthrough' && walkthroughBackRef.current?.()) return true;
  return returnToList();
 }, [route.type, returnToList]);

 React.useEffect(() => {
  setNavigation((current) => {
   if (current.ownerKey === ownerKey) return current;
   if (current.mode !== 'turn') setTurnFileRequest(null);
   return { ownerKey, mode: 'working', route: LIST_ROUTE };
  });
  setModeMenuOpen(false);
 }, [ownerKey]);
 React.useEffect(() => { if (!visible) setModeMenuOpen(false); }, [visible]);
 const requestedPr = usePullRequestSelectionStore((state) => state.diffRequests.get(rootDirectory));
 const requestedContext = usePullRequestSelectionStore((state) => state.diffContexts.get(rootDirectory));
 React.useEffect(() => {
  if (!visible || !requestedPr) return;
  changeMode('pr');
 }, [changeMode, requestedPr, visible]);
 const settleRequestedPr = React.useCallback(() => {
  if (requestedPr) usePullRequestSelectionStore.getState().settleDiffRequest(rootDirectory, requestedPr);
 }, [requestedPr, rootDirectory]);

 React.useEffect(() => {
  if (!initialCommit || handledCommitRequests.has(initialCommit) || !commitRequestShown(currentDirectory, initialCommit)) return;
  handledCommitRequests.add(initialCommit);
  changeMode('commit');
 }, [changeMode, currentDirectory, initialCommit]);

 // Allow the host (MobileApp) to push us into a specific diff when the surface
 // is reopened or when an external trigger (e.g. a changed-file tap in chat) requests
 // a different file mid-session.
 React.useEffect(() => {
  if (!initialDiff?.path) return;
  if (initialDiff.scope === 'turn') {
   if (takenTurnRequests.has(initialDiff)) return;
   takenTurnRequests.add(initialDiff);
   const pin = { turnId: initialDiff.turnId, turnSessionId: initialDiff.sessionId, turnDirectory: initialDiff.directory };
   setTurnFileRequest({
    file: initialDiff.path, sessionId: initialDiff.sessionId ?? useSessionUIStore.getState().currentSessionId,
    directory: initialDiff.directory ?? null, panelSessionId: useSessionUIStore.getState().currentSessionId,
    turnId: initialDiff.turnId,
   });
   setNavigation({ ownerKey: ownerKeyRef.current, mode: 'turn', route: LIST_ROUTE, ...pin });
   return;
  }
  // A new external target is a working-tree diff, regardless of the last
  // comparison mode. Changing directories alone must not replay this target.
  setTurnFileRequest(null);
  setNavigation({ ownerKey: ownerKeyRef.current, mode: 'working', route: { type: 'diff', path: initialDiff.path, staged: initialDiff.staged } });
 }, [initialDiff]);

 return {
  ownerKey, ownerKeyRef, navigation, setNavigation, mode, modeMenuOpen, setModeMenuOpen, changeMode, route, setRoute,
  turnFileRequest, setTurnFileRequest, returnToList, registerWalkthroughBackHandler, goBack, requestedContext,
  requestedSource: requestedPr?.source, requestedSourceContext: requestedPr?.context, settleRequestedPr,
 };
}

export type MobileChangesRouting = ReturnType<typeof useMobileChangesRouting>;
