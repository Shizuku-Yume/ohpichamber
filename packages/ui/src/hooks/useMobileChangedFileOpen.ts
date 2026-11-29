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
    const tapStillOnScreen = () => visibleRef.current && gated();
    void openChangedFileWithoutRepository(file, sessionFolder, files, tapStillOnScreen).then((opened) => {
      if (!tapStillOnScreen()) return;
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
    const continuingRepick = mode === 'working' && request.repicked === true;
    if (!continuingRepick && mode !== 'turn') return;
    const file = toAbsoluteFilePath(request.directory || rootDirectory, request.file);
    if (!continuingRepick) {
      if (!turnDiffSettled || turnDiff?.state !== 'ready') return;
      const inTurn = findRepoFile(file, turnDirectory, turnFiles.map((entry) => entry.path));
      if (inTurn) return;
    }
    if (!statusReady) return;
    const nestedRepositoryHidesFile = !continuingRepick && repositoryOptions && repositoryOptions.length > 0 && currentDirectory;
    if (nestedRepositoryHidesFile) {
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
