import React from 'react';
import { toast } from '@/components/ui';
import { type FileStatSnapshot, fileStatSnapshotForRequestedPath } from '../../fileStatChange';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useUIStore } from '@/stores/useUIStore';
import { useI18n } from '@/lib/i18n';
import { problemMessage } from '@/lib/problemMessage';
import { normalizePath, toComparablePath, isPathWithinRoot, getDisplayPath } from './fileViewPaths';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { throwHostError } from '@/lib/hostProblem';
import { isBinaryFile, isDrawioFile } from '@/lib/toolHelpers';
import { shouldAllowFileDraftSave, shouldScheduleFileAutosave } from '@/lib/fileEditorAutosave';
import { prepareFileEditorContent, serializeEditorContent } from '../../fileEditorContent';
import { getRuntimeKey, getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { isFilePathMoveInFlight, rebaseMovedPath, subscribeToFilePathMoves } from '@/lib/filePathMoves';
import { isFileMissingError } from '@/lib/api/files-errors';
import { sessionEvents } from '@/lib/sessionEvents';
import { syncScheduledTaskLoops } from '@/lib/scheduledTasksApi';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { type useFileDiagram } from './useFilePreviewModes';
import { type useFileDocument } from './useFileDocument';
import { type useFileScope } from './useFileScope';
import { type useFileTabs } from './useFileTabs';

type KeptDraft = { runtime: string; root: string; path: string; base: string; text: string };
const drafts = new Map<string, KeptDraft>();
const writes = new Map<string, Promise<{ success: boolean; path: string }>>();
const draftKey = (runtime: string, root: string, path: string) =>
  JSON.stringify([runtime, toComparablePath(normalizePath(root)), toComparablePath(normalizePath(path))]);

export const hasFileDraft = (root: string, path: string) => drafts.has(draftKey(getRuntimeKey(), root, path));

export function useFileDraft() {
  const [draftContent, setLoadedDraft] = React.useState('');
  const recordEdit = React.useRef<((text: string) => void) | null>(null);
  const setDraftContent = React.useCallback((text: string) => {
    recordEdit.current?.(text);
    setLoadedDraft(text);
  }, []);
  const [isSaving, setIsSaving] = React.useState(false);
  const autoSaveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [autoSaveStatus, setAutoSaveStatus] = React.useState<'idle' | 'saved'>('idle');
  const autoSaveEnabled = useUIStore((state) => state.autoSaveEnabled);
  const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
  const setAutoSaveEnabled = useUIStore((state) => state.setAutoSaveEnabled);

  return { draftContent, setDraftContent, setLoadedDraft, recordEdit, isSaving, setIsSaving, autoSaveTimerRef, autoSaveStatus, setAutoSaveStatus, autoSaveEnabled, shortcutOverrides, setAutoSaveEnabled };
}

export function useFileSaving({ diagram, draft, fileDocument, scope, tabs, files, t }: {
  diagram: Pick<ReturnType<typeof useFileDiagram>, 'diagramSavedXmlRef' | 'diagramXmlRef'>;
  draft: Pick<ReturnType<typeof useFileDraft>, 'autoSaveEnabled' | 'autoSaveTimerRef' | 'draftContent' | 'isSaving' | 'setAutoSaveStatus' | 'setLoadedDraft' | 'recordEdit' | 'setIsSaving'>;
  fileDocument: Pick<ReturnType<typeof useFileDocument>, 'contentDetectedBinary' | 'fileContent' | 'fileContentRevision' | 'fileLoading' | 'lastLoadedFileContentRef' | 'lastLoadedFileRevisionRef' | 'lastLoadedFileStatRef' | 'loadedFileLineEnding' | 'loadedFilePath' | 'pendingPathMoveRef' | 'setFileContent' | 'setFileContentRevision' | 'setLoadedFileLineEnding'>;
  scope: Pick<ReturnType<typeof useFileScope>, 'root'>;
  tabs: Pick<ReturnType<typeof useFileTabs>, 'openPaths' | 'removeUnselectedOpenPath' | 'resolveFileReadOptions' | 'selectedFile'>;
  files: ReturnType<typeof useRuntimeAPIs>['files'];
  t: ReturnType<typeof useI18n>['t'];
}) {
  const { diagramSavedXmlRef, diagramXmlRef } = diagram;
  const { autoSaveEnabled, autoSaveTimerRef, draftContent, isSaving, setAutoSaveStatus, setLoadedDraft, recordEdit, setIsSaving } = draft;
  const { contentDetectedBinary, fileContent, fileContentRevision, fileLoading, lastLoadedFileContentRef, lastLoadedFileRevisionRef, lastLoadedFileStatRef, loadedFileLineEnding, loadedFilePath, pendingPathMoveRef, setFileContent, setFileContentRevision, setLoadedFileLineEnding } = fileDocument;
  const { root } = scope;
  const { openPaths, removeUnselectedOpenPath, resolveFileReadOptions, selectedFile } = tabs;

  const runtime = getRuntimeKey();
  const switchRevision = getRuntimeSwitchRevision();
  const selectedPath = selectedFile?.path ?? '';
  const key = draftKey(runtime, root, selectedPath);
  const active = React.useRef<{ key: string; root: string } | null>(null);
  const loaded = React.useRef<{ key: string; base: string } | null>(null);

  React.useLayoutEffect(() => {
    active.current = { key, root };
    setIsSaving(false);
    setAutoSaveStatus('idle');
    const unsubscribe = subscribeToFilePathMoves(({ runtimeKey, from, to }) => {
      if (runtimeKey !== runtime) return;
      if (loaded.current && loaded.current.key === key) {
        const moved = rebaseMovedPath(selectedPath, from, to);
        if (moved) loaded.current.key = draftKey(runtimeKey, root, moved);
      }
      for (const [previous, kept] of [...drafts]) {
        if (kept.runtime !== runtimeKey) continue;
        const moved = rebaseMovedPath(kept.path, from, to);
        if (!moved) continue;
        const next = draftKey(runtimeKey, kept.root, moved);
        drafts.delete(previous);
        drafts.set(next, { ...kept, path: moved });
      }
    });
    return () => {
      active.current = null;
      unsubscribe();
    };
  }, [key, root, runtime, selectedPath, setAutoSaveStatus, setIsSaving]);

  React.useLayoutEffect(() => {
    const owner = loaded.current;
    if (owner?.key !== key || !selectedPath || loadedFilePath !== selectedPath || fileLoading || contentDetectedBinary) return;
    const keepEdit = (text: string) => {
      if (text === owner.base && !writes.has(key)) {
        drafts.delete(key);
      } else {
        const base = drafts.get(key)?.base ?? owner.base;
        drafts.set(key, { runtime, root, path: selectedPath, base, text });
      }
    };
    recordEdit.current = (text) => {
      if (text !== '' || owner.base === '') keepEdit(text);
    };
    if (draftContent === '' && owner.base !== '') keepEdit(draftContent);
    return () => { recordEdit.current = null; };
  }, [contentDetectedBinary, draftContent, fileContentRevision, fileLoading, key, loadedFilePath, recordEdit, root, runtime, selectedPath]);

  const readFile = React.useCallback(async (path: string, cacheOptions?: { fresh?: boolean }): Promise<string> => {
    const requestedKey = draftKey(runtime, root, path);
    const writing = writes.get(requestedKey);
    if (writing) await writing;
    if (getRuntimeKey() !== runtime || getRuntimeSwitchRevision() !== switchRevision) throw new Error(t('filesView.error.readFileFailed'));
    const fresh = Boolean(cacheOptions?.fresh || writing || drafts.has(requestedKey));
    const options = resolveFileReadOptions(path);
    if (files.readFile) {
      const result = await files.readFile(path, {
        ...options,
        directory: root || undefined,
        fresh,
      });
      return result.content ?? '';
    }

    const params = new URLSearchParams({ path });
    if (options.allowOutsideWorkspace) {
      params.set('allowOutsideWorkspace', 'true');
    }
    if (root) {
      params.set('directory', root);
    }
    const response = await runtimeFetch(
      `/api/fs/read?${params.toString()}`,
      { cache: fresh ? 'no-store' : 'default', signal: AbortSignal.timeout(30_000) },
    );
    if (!response.ok) {
      await throwHostError(response);
    }
    return response.text();
  }, [files, resolveFileReadOptions, root, runtime, switchRevision, t]);

  const readFileStat = React.useCallback(async (path: string): Promise<FileStatSnapshot | null> => {
    if (files.statFile) {
      const options = resolveFileReadOptions(path);
      const revision = lastLoadedFileRevisionRef.current;
      const stale = () => revision !== lastLoadedFileRevisionRef.current || getRuntimeKey() !== runtime || getRuntimeSwitchRevision() !== switchRevision;
      try {
        const result = await files.statFile(path, { ...options, directory: root || undefined });
        if (stale()) return null;
        return fileStatSnapshotForRequestedPath(normalizePath(path), result);
      } catch (error) {
        if (stale()) return null;
        throw error;
      }
    }
    return null;
  }, [files, lastLoadedFileRevisionRef, resolveFileReadOptions, root, runtime, switchRevision]);

  React.useEffect(() => {
    if (!root || !files.statFile || openPaths.length === 0) {
      return;
    }

    let cancelled = false;
    const paths = [...openPaths];

    void Promise.all(paths.map(async (path) => {
      try {
        const options = resolveFileReadOptions(path);
        const stat = await files.statFile?.(path, { ...options, directory: root || undefined });
        if (!cancelled && stat && !stat.isFile && !hasFileDraft(root, path)) {
          removeUnselectedOpenPath(root, path);
        }
      } catch (error) {
        if (!cancelled && isFileMissingError(error) && !hasFileDraft(root, path)) {
          removeUnselectedOpenPath(root, path);
        }
      }
    }));

    return () => {
      cancelled = true;
    };
  }, [files, openPaths, removeUnselectedOpenPath, resolveFileReadOptions, root]);

  const isDirty = draftContent !== fileContent;
  const conflict = React.useCallback(() => `${t('diffView.change.conflicted')}: ${selectedPath}`, [selectedPath, t]);

  const applyLoadedTextContent = React.useCallback((content: string) => {
    const { content: editorContent, lineEnding } = prepareFileEditorContent(content);
    loaded.current = { key, base: editorContent };
    const kept = drafts.get(key);
    const text = kept?.text ?? editorContent;
    if (text === editorContent) drafts.delete(key);
    else if (kept && kept.base !== editorContent) toast.warning(conflict());
    lastLoadedFileStatRef.current = null;
    lastLoadedFileContentRef.current = content;
    lastLoadedFileRevisionRef.current += 1;
    setFileContentRevision((revision) => revision + 1);
    setLoadedFileLineEnding(lineEnding);
    setFileContent(editorContent);
    diagramXmlRef.current = text;
    diagramSavedXmlRef.current = editorContent;
    setLoadedDraft(text);
    return text;
  }, [conflict, diagramSavedXmlRef, diagramXmlRef, key, lastLoadedFileContentRef, lastLoadedFileRevisionRef, lastLoadedFileStatRef, setLoadedDraft, setFileContent, setFileContentRevision, setLoadedFileLineEnding]);

  const saveDraft = React.useCallback(async (mode: 'manual' | 'auto' | 'leaving' = 'manual') => {
    if (!selectedFile || !files.writeFile) {
      toast.error(t('filesView.toast.savingNotSupported'));
      return false;
    }

    const selectedIsBinary = isBinaryFile(selectedFile.path) || contentDetectedBinary;
    if (!shouldAllowFileDraftSave({
      selectedFilePath: selectedFile.path,
      loadedFilePath,
      fileLoading,
      isDirty,
      draftContent,
      fileContent,
      isNonEditableBinary: selectedIsBinary,
    })) {
      if (selectedIsBinary) {
        console.warn(`[saveDraft] refusing to save binary file "${selectedFile.path}".`);
      } else if (draftContent === '' && fileContent !== '' && loadedFilePath !== selectedFile.path) {
        console.warn(
          `[saveDraft] refusing to save empty draft for "${selectedFile.path}" (${fileContent.length} bytes were expected). ` +
          'The file may have been read during a concurrent write (O_TRUNC race). ' +
          'Try again after content finishes loading if the save was intentional.',
        );
      }
      return false;
    }

    if (!isDirty) {
      return true;
    }

    const owner = loaded.current;
    const sameRuntime = () => getRuntimeKey() === runtime && getRuntimeSwitchRevision() === switchRevision;
    const current = () => sameRuntime() && active.current?.key === key && loaded.current === owner;
    const leaving = mode === 'leaving' && sameRuntime() && active.current?.root === root && active.current.key !== key;
    if (owner?.key !== key || (!leaving && !current()) || isSaving || writes.has(key) || pendingPathMoveRef.current || isFilePathMoveInFlight(selectedFile.path)) {
      return false;
    }

    const kept = drafts.get(key);
    if (!kept || kept.text !== draftContent) return false;
    if (kept.base !== fileContent) {
      if (mode !== 'manual' || !window.confirm(`${conflict()}\n${t('sidebarFilesTree.dialog.uploadConflicts.title')}`)) return false;
    }

    if (!leaving) setIsSaving(true);
    try {
      if (leaving) {
        const disk = await readFile(selectedFile.path, { fresh: true });
        if (!sameRuntime() || active.current?.root !== root || active.current.key === key
          || drafts.get(key) !== kept || writes.has(key) || isFilePathMoveInFlight(selectedFile.path)) return false;
        if (prepareFileEditorContent(disk).content !== kept.base) {
          toast.warning(conflict());
          return false;
        }
      }
      const contentToWrite = serializeEditorContent(draftContent, loadedFileLineEnding);
      const writing = files.writeFile(selectedFile.path, contentToWrite, { mustExist: true, directory: root });
      writes.set(key, writing);
      const result = await writing.finally(() => { writes.delete(key); });
      if (!result?.success) {
        toast.error(t('filesView.toast.writeFileFailed'));
        return false;
      }
      owner.base = draftContent;
      const latest = drafts.get(key);
      if (latest?.text === draftContent) drafts.delete(key);
      else if (latest) drafts.set(key, { ...latest, base: draftContent });
      if (!sameRuntime()) return false;
      if (root && isPathWithinRoot(selectedFile.path, root)) {
        const relativePath = getDisplayPath(root, selectedFile.path);
        if (relativePath) {
          sessionEvents.requestGitRefresh({ directory: root, paths: [relativePath] });
        }
      }
      if (root && /(?:^|\/)\.agents\/loops\/[^/]+\.md$/i.test(normalizePath(selectedFile.path))) {
        const project = useProjectsStore.getState().projects.find((entry) => normalizePath(entry.path) === normalizePath(root));
        if (project) {
          try {
            await syncScheduledTaskLoops(project.id);
          } catch (error) {
            toast.error(problemMessage(error, t('sessions.scheduledTasks.dialog.toast.updateFailed')));
          }
        }
      }
      if (!current()) return false;
      const stat = await readFileStat(selectedFile.path).catch(() => null);
      if (!current()) return false;
      lastLoadedFileStatRef.current = stat;
      lastLoadedFileContentRef.current = contentToWrite;
      lastLoadedFileRevisionRef.current += 1;
      setFileContent(draftContent);
      if (isDrawioFile(selectedFile.path)) {
        diagramXmlRef.current = drafts.get(key)?.text ?? draftContent;
        diagramSavedXmlRef.current = draftContent;
      }
      return !drafts.has(key);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('filesView.toast.saveFailed'));
      return false;
    } finally {
      if (current()) setIsSaving(false);
    }
  }, [conflict, contentDetectedBinary, diagramSavedXmlRef, diagramXmlRef, draftContent, fileContent, fileLoading, files, isDirty, isSaving, key, lastLoadedFileContentRef, lastLoadedFileRevisionRef, lastLoadedFileStatRef, loadedFileLineEnding, loadedFilePath, pendingPathMoveRef, readFile, readFileStat, root, runtime, selectedFile, setFileContent, setIsSaving, switchRevision, t]);

  const AUTO_SAVE_DELAY = 1500;

  React.useEffect(() => {
    if (!autoSaveEnabled) setAutoSaveStatus('idle');
    const canWrite = Boolean(selectedFile && files.writeFile);
    const selectedIsBinary = Boolean(selectedFile?.path && (isBinaryFile(selectedFile.path) || contentDetectedBinary));
    if (!shouldScheduleFileAutosave({
      autoSaveEnabled,
      isDirty,
      canWrite,
      isSaving,
      fileLoading,
      selectedFilePath: selectedFile?.path,
      loadedFilePath,
      isNonEditableBinary: selectedIsBinary,
    })) {
      return;
    }

    autoSaveTimerRef.current = setTimeout(() => {
      void saveDraft('auto').then((saved) => {
        if (!saved) return;
        setAutoSaveStatus('saved');
        setTimeout(() => setAutoSaveStatus('idle'), 2000);
      });
    }, AUTO_SAVE_DELAY);

    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
        if (active.current?.root === root && active.current.key !== key && useUIStore.getState().autoSaveEnabled) {
          void saveDraft('leaving');
        }
      }
    };
  }, [autoSaveEnabled, autoSaveTimerRef, contentDetectedBinary, draftContent, fileContent, fileLoading, isDirty, key, root, loadedFilePath, selectedFile, files.writeFile, isSaving, saveDraft, setAutoSaveStatus]);

  const saveNow = React.useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (!isSaving) {
      void saveDraft().then((saved) => {
        if (!saved) return;
        setAutoSaveStatus('saved');
        setTimeout(() => setAutoSaveStatus('idle'), 2000);
      });
    }
  }, [autoSaveTimerRef, isSaving, saveDraft, setAutoSaveStatus]);

  return {
    readFile, readFileStat, isDirty, applyLoadedTextContent, saveDraft, AUTO_SAVE_DELAY, saveNow,
  };
}
