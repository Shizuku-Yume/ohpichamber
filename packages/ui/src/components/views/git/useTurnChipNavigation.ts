import React from 'react';
import { findRepoFile, isFilePathWithinDirectory, isSameRepoFile, toAbsoluteFilePath } from '@/lib/path-utils';
import { discoversNestedRepos, findFileRepository } from '@/lib/nestedRepositories';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useUIStore } from '@/stores/useUIStore';
import { useGitStore, type NestedRepoDiscovery } from '@/stores/useGitStore';
import type { FilesAPI, GitAPI } from '@/lib/api/types';
import type { TurnSnapshotDiff } from '../turnSnapshotDiff';
import {
  beginChangedFileOpen, createLatestRequestGate, isProjectFileOutsideRepositories, openChangedFileWithoutRepository,
} from '../files/openChangedFileWithoutRepository';

const inFolder = (file: string, folder: string | undefined) =>
  !file.split(/[\\/]/).includes('..') && isFilePathWithinDirectory(file, folder);

export function useTurnChipNavigation(options: {
  visible: boolean;
  isTurnScope: boolean;
  currentSessionId: string | null;
  turnDiffSettled: boolean;
  lastTurnDiffs: readonly TurnSnapshotDiff[];
  rootDirectory: string | undefined;
  effectiveDirectory: string | undefined;
  rootIsGitRepo: boolean | null;
  nestedRepos: NestedRepoDiscovery | undefined;
  repositoryOptions: readonly string[] | undefined;
  files: FilesAPI;
  git: Pick<GitAPI, 'getGitStatus'>;
  reveal: (path: string) => void;
}) {
  const {
    visible, isTurnScope, currentSessionId, turnDiffSettled, lastTurnDiffs, rootDirectory, effectiveDirectory,
    rootIsGitRepo, nestedRepos, repositoryOptions, files, git, reveal,
  } = options;
  const pendingTurnDiffFile = useUIStore((state) => state.pendingTurnDiffFile);
  const [gate] = React.useState(createLatestRequestGate);
  const file = pendingTurnDiffFile?.file ? toAbsoluteFilePath(rootDirectory, pendingTurnDiffFile.file) : '';
  const listed = file && findRepoFile(file, rootDirectory, lastTurnDiffs.flatMap((diff) => diff.file ?? []));
  const repositories = [
    ...(rootIsGitRepo && rootDirectory ? [rootDirectory] : []),
    ...(Array.isArray(nestedRepos) ? nestedRepos : []),
    ...(repositoryOptions ?? []),
  ].filter((path) => inFolder(path, rootDirectory));
  const repository = file ? findFileRepository(file, repositories) : null;
  const outsideRepositories = isProjectFileOutsideRepositories(file, { rootDirectory, rootIsGitRepo, nestedRepos, repositories });

  React.useLayoutEffect(() => {
    if (!pendingTurnDiffFile || !visible || !isTurnScope) return;
    const ui = useUIStore.getState();
    const stillPending = () => useUIStore.getState().pendingTurnDiffFile === pendingTurnDiffFile;
    if (!stillPending()) return;
    if (pendingTurnDiffFile.panelSessionId !== currentSessionId || !file) {
      ui.setPendingTurnDiffFile(null);
      return;
    }
    if (!turnDiffSettled) return;
    if (listed) {
      ui.setPendingTurnDiffFile(null);
      reveal(listed);
      return;
    }
    if (!rootDirectory || !inFolder(file, rootDirectory)) {
      ui.setPendingTurnDiffFile(null);
      return;
    }
    if (nestedRepos === undefined && discoversNestedRepos(rootDirectory, useDirectoryStore.getState().homeDirectory)) return;
    const isLatest = beginChangedFileOpen(gate, currentSessionId);
    const selected = useGitStore.getState().nestedRepoSelection.get(rootDirectory);
    const isCurrent = () => isLatest() && stillPending()
      && useGitStore.getState().nestedRepoSelection.get(rootDirectory) === selected;
    const showWorkingChanges = (target = file) => {
      if (!isCurrent()) return;
      ui.setPendingTurnDiffFile(null);
      if (repository && repository !== effectiveDirectory) {
        useGitStore.getState().selectNestedRepo(rootDirectory, repository);
      }
      ui.setPendingDiffFile(target, false, 'working');
    };
    const openFile = async () => {
      const opened = await openChangedFileWithoutRepository(file, rootDirectory, files, isCurrent);
      if (opened && stillPending()) ui.setPendingTurnDiffFile(null);
      else if (isCurrent() && outsideRepositories) ui.setPendingTurnDiffFile(null);
      else if (!opened) showWorkingChanges();
    };
    if (outsideRepositories) {
      void openFile();
      return gate.cancel;
    }
    if (!repository || !Array.isArray(nestedRepos)) {
      showWorkingChanges();
      return;
    }

    void git.getGitStatus(repository, { mode: 'light', fresh: true }).then((status) => {
      if (!isCurrent()) return;
      const matches = (path: string) => isSameRepoFile(file, null, toAbsoluteFilePath(repository, path));
      if (status.files.some(({ path }) => matches(path))) return showWorkingChanges();
      const renamed = status.files.find(({ previousPath }) => previousPath && matches(previousPath));
      if (renamed) {
        const target = toAbsoluteFilePath(repository, renamed.path);
        return showWorkingChanges(inFolder(target, repository) ? target : file);
      }
      const inUntrackedFolder = status.files.some(({ path }) =>
        path.endsWith('/') && inFolder(file, toAbsoluteFilePath(repository, path)));
      if (!status.current || status.unborn || inUntrackedFolder) return showWorkingChanges();
      return openFile();
    }, () => showWorkingChanges());
    return gate.cancel;
  }, [currentSessionId, effectiveDirectory, file, files, gate, git, isTurnScope, listed, nestedRepos, outsideRepositories,
    pendingTurnDiffFile, repository, reveal, rootDirectory, turnDiffSettled, visible]);
}
