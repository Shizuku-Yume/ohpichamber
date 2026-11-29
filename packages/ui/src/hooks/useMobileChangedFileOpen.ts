import React from 'react';

import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { TurnFileRequestState } from './useTurnFileRequestRouting';
import type { TurnDiff } from '@openchamber/agent-contract';
import { findRepoFile, toAbsoluteFilePath, isFilePathWithinDirectory } from '@/lib/path-utils';
import { findFileRepository } from '@/lib/nestedRepositories';
import {
  beginChangedFileOpen,
  createLatestRequestGate,
  openChangedFileWithoutRepository,
} from '@/components/views/files/openChangedFileWithoutRepository';
import { useMobileAppActions } from '@/apps/mobileAppContext';

/**
 * The phone's fallback for a file chip neither the turn diff nor the working
 * list holds (an older or collapsed change, a file already committed): open
 * the file itself in the Files surface, scoped to its session folder. A file
 * outside that folder, one the open refuses (deleted, binary, too large) or a
 * tap superseded before the read ends stays on the Changes list — only a
 * successful open brings Files forward.
 *
 * The surface marks the request `missed` once both lists settled without the
 * file; this hook owns the open attempt and its lifecycle.
 */
export const useMobileChangedFileOpen = ({
  request,
  rootDirectory,
  visible,
  clearRequest,
  showWorkingList,
}: {
  request: (TurnFileRequestState & { missed?: boolean }) | null;
  rootDirectory: string;
  visible: boolean;
  clearRequest: () => void;
  showWorkingList: () => void;
}): void => {
  const { files } = useRuntimeAPIs();
  const mobileActions = useMobileAppActions();
  const visibleRef = React.useRef(visible);
  React.useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);
  React.useEffect(() => {
    if (!request?.missed || !visible) return;
    const sessionFolder = request.directory || rootDirectory;
    const file = toAbsoluteFilePath(sessionFolder, request.file);
    if (!isFilePathWithinDirectory(file, sessionFolder)) {
      showWorkingList();
      return;
    }
    const gate = createLatestRequestGate();
    const gated = beginChangedFileOpen(gate, request.panelSessionId);
    // A read that ends after the surface hid (drawer closed, another tab, a
    // newer tap) opens nothing and shows no toast: only a tap still on screen
    // may bring Files forward.
    const isCurrent = () => visibleRef.current && gated();
    void openChangedFileWithoutRepository(file, sessionFolder, files, isCurrent).then((opened) => {
      if (!isCurrent()) return;
      if (!opened) {
        showWorkingList();
        return;
      }
      clearRequest();
      mobileActions?.openFiles();
    });
    return () => gate.cancel();
  }, [files, mobileActions, request, rootDirectory, visible, clearRequest, showWorkingList]);
};

/**
 * Marks a turn-file request `missed` once the settled turn diff and the
 * working list both lack the file (an older or collapsed change, a committed
 * file); the open fallback above owns it from there. A file the working list
 * holds routes to its working diff instead, and the request ends.
 */
export const useTurnFileMissedDetection = ({
  request,
  visible,
  mode,
  routeType,
  navigationOwnerKey,
  ownerKey,
  turnDiffSettled,
  turnDiff,
  turnFiles,
  rootDirectory,
  turnDirectory,
  statusReady,
  currentDirectory,
  changeEntries,
  setRequest,
  repositoryOptions,
  selectRepository,
  openWorkingDiff,
}: {
  request: TurnFileRequestState | null;
  visible: boolean;
  mode: string;
  routeType: string;
  navigationOwnerKey: string;
  ownerKey: string;
  turnDiffSettled: boolean;
  turnDiff: TurnDiff | null;
  turnFiles: readonly { path: string }[];
  rootDirectory: string;
  turnDirectory: string;
  statusReady: boolean;
  currentDirectory: string | undefined;
  changeEntries: readonly { path: string }[];
  repositoryOptions: readonly string[] | null;
  selectRepository: (repository: string) => void;
  setRequest: (request: TurnFileRequestState | null) => void;
  openWorkingDiff: (path: string) => void;
}): void => {
  React.useEffect(() => {
    if (!request || request.missed || !visible) return;
    if (routeType !== 'list' || navigationOwnerKey !== ownerKey) return;
    // After a repository repick the surface is in working mode under the
    // file's repository: the working list settles there and the chain resumes.
    // Before it the request routes only out of turn mode.
    const continuingRepick = mode === 'working' && request.repicked === true;
    if (!continuingRepick && mode !== 'turn') return;
    const file = toAbsoluteFilePath(request.directory || rootDirectory, request.file);
    if (!continuingRepick) {
      if (!turnDiffSettled || turnDiff?.state !== 'ready') return;
      const inTurn = findRepoFile(file, turnDirectory, turnFiles.map((entry) => entry.path));
      if (inTurn) return;
    }
    if (!statusReady) return;
    // A file whose working entry lives in a nested repository is invisible to
    // the list while another repository is selected: route the surface to its
    // repository once instead of opening the raw file over its live diff.
    if (!continuingRepick && repositoryOptions && repositoryOptions.length > 0 && currentDirectory) {
      const holder = findFileRepository(file, repositoryOptions);
      if (holder && holder !== currentDirectory && !request.repicked) {
        selectRepository(holder);
        setRequest({ ...request, repicked: true });
        return;
      }
    }
    const listed = findRepoFile(file, currentDirectory ?? '', changeEntries.map((entry) => entry.path));
    if (listed) {
      setRequest(null);
      openWorkingDiff(listed);
      return;
    }
    setRequest({ ...request, missed: true });
  }, [request, visible, mode, routeType, navigationOwnerKey, ownerKey, turnDiffSettled, turnDiff, turnDirectory, turnFiles, rootDirectory, statusReady, currentDirectory, changeEntries, repositoryOptions, selectRepository, setRequest, openWorkingDiff]);
};
