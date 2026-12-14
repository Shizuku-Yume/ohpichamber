import React from 'react';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useFileSearchStore } from '@/stores/useFileSearchStore';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { toastContextFileOpenFailure, validateContextFileOpen } from '@/lib/contextFileOpenGuard';
import { buildCommandPaletteFileSearchKey, scoreCommandPaletteFiles } from './commandPaletteFilesState';
import { splitRelativePath } from './commandPaletteMatches';
import { normalizePath } from './commandPaletteSearch';

export type FileHit = { path: string; name: string; relativePath: string };

export function useCommandPaletteFiles(isCommandPaletteOpen: boolean, trimmedQuery: string, close: () => void) {
  const openContextFile = useUIStore((s) => s.openContextFile);
  const effectiveDirectory = useEffectiveDirectory();
  const searchFiles = useFileSearchStore((s) => s.searchFiles);
  const { files: filesApi } = useRuntimeAPIs();
  const currentRoot = React.useMemo(
    () => (effectiveDirectory ? normalizePath(effectiveDirectory) : null),
    [effectiveDirectory],
  );

  const [fileResults, setFileResults] = React.useState<FileHit[]>([]);
  const [fileResultsKey, setFileResultsKey] = React.useState('');

  const fileSearchKey = buildCommandPaletteFileSearchKey(currentRoot, trimmedQuery);

  const availableWorktrees = useSessionWorktreeStore((s) => s.availableWorktrees);
  const nestedWorktreePrefixes = React.useMemo(() => {
    if (!currentRoot) return [];
    return availableWorktrees
      .map((worktree) => normalizePath(worktree.path))
      .filter((path) => path.startsWith(`${currentRoot}/`))
      .map((path) => `${path}/`);
  }, [availableWorktrees, currentRoot]);
  const nestedWorktreePrefixesRef = React.useRef(nestedWorktreePrefixes);
  nestedWorktreePrefixesRef.current = nestedWorktreePrefixes;

  React.useEffect(() => {
    if (!isCommandPaletteOpen || !fileSearchKey || !currentRoot) {
      setFileResults([]);
      setFileResultsKey('');
      return;
    }
    let cancelled = false;
    const excludedPrefixes = nestedWorktreePrefixesRef.current;
    const limit = excludedPrefixes.length > 0 ? 100 : 40;
    void searchFiles(currentRoot, trimmedQuery, limit, { type: 'file' })
      .then((results) => {
        if (cancelled) return;
        setFileResults(
          results
            .map((file) => ({
              path: normalizePath(file.path),
              name: file.name,
              relativePath: file.relativePath,
            }))
            .filter((file) => !excludedPrefixes.some((prefix) => file.path.startsWith(prefix))),
        );
        setFileResultsKey(fileSearchKey);
      })
      .catch(() => {
        if (!cancelled) {
          setFileResults([]);
          setFileResultsKey(fileSearchKey);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isCommandPaletteOpen, currentRoot, trimmedQuery, fileSearchKey, searchFiles]);

  const scoredFiles = React.useMemo(() => {
    if (!isCommandPaletteOpen) return [];
    return scoreCommandPaletteFiles(fileResults, trimmedQuery, fileSearchKey, fileResultsKey);
  }, [isCommandPaletteOpen, fileResults, fileResultsKey, fileSearchKey, trimmedQuery]);

  const isFileSearchStale = isCommandPaletteOpen && fileSearchKey.length > 0 && fileResultsKey !== fileSearchKey;

  const contextTabs = useUIStore((s) => (isCommandPaletteOpen && currentRoot ? s.contextPanelByDirectory[currentRoot]?.tabs : undefined));
  const openFiles = React.useMemo<FileHit[]>(() => {
    if (!currentRoot || !contextTabs) return [];
    return contextTabs
      .filter((tab) => tab.mode === 'file' && tab.targetPath)
      .sort((a, b) => b.touchedAt - a.touchedAt)
      .slice(0, 5)
      .flatMap((tab) => {
        const path = normalizePath(tab.targetPath ?? '');
        if (!path) return [];
        const relativePath = path.startsWith(`${currentRoot}/`) ? path.slice(currentRoot.length + 1) : path;
        return [{ path, name: splitRelativePath(relativePath).name, relativePath }];
      });
  }, [contextTabs, currentRoot]);

  const handleOpenFile = React.useCallback(
    async (filePath: string) => {
      if (!currentRoot) return;
      const validation = await validateContextFileOpen(filesApi, filePath, { directory: currentRoot });
      if (!validation.ok) {
        toastContextFileOpenFailure(filePath, validation);
        return;
      }
      openContextFile(currentRoot, filePath);
      close();
    },
    [currentRoot, filesApi, openContextFile, close],
  );

  return { openFiles, scoredFiles, isFileSearchStale, handleOpenFile };
}
