import React from 'react';
import { afterDelay } from '@/lib/timing/afterDelay';
import { everyInterval } from '@/lib/timing/everyInterval';
import { throwHostError } from '@/lib/hostProblem';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { registerOpenPlan } from '@/components/session/project-context/openPlanViews';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import { createPlanSaveQueue } from '@/lib/planSaveQueue';
import { observeProjectContext } from '@/lib/projectContextSync';
import { createFileContentPoller } from './fileContentPoller';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { fetchProjectPlan, resolveProjectContextId, type ProjectRef, type SavedProjectPlanTarget } from '@/lib/projectContextApi';
import { getRuntimeKey } from '@/lib/runtime-switch';

const LEADING_HEADING = /^\s*#\s+.+?(?:\n+|$)/;

const WATCHED_PLAN_POLL_MS = 2_000;

type DocumentInput = {
  activeRuntimeKey: string;
  homeDirectory: string | null;
  savedPlanId: string | null;
  savedPlanProjectRef: ProjectRef | null;
  sessionDirectory: string;
  targetPath: string | null;
};

export function usePlanDocument({
  activeRuntimeKey, homeDirectory, savedPlanId, savedPlanProjectRef, sessionDirectory, targetPath,
}: DocumentInput) {
  const runtimeApis = useRuntimeAPIs();
  const [heldForMove, setHeldForMove] = React.useState(false);
  const savedPlanKey = savedPlanProjectRef && savedPlanId
    ? JSON.stringify(['saved-plan', activeRuntimeKey, resolveProjectContextId(savedPlanProjectRef), savedPlanId])
    : null;
  const [resolvedPath, setResolvedPath] = React.useState<string | null>(null);
  const [loadedProjectPlanId, setLoadedProjectPlanId] = React.useState<string | null>(null);
  const [loadedProjectPlanPath, setLoadedProjectPlanPath] = React.useState<string | null>(null);
  const hasDocument = Boolean(resolvedPath) || Boolean(loadedProjectPlanId);
  const [content, setContent] = React.useState<string>('');
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const previewContent = React.useMemo(() => {
    const heading = LEADING_HEADING.exec(content);
    return heading ? content.slice(heading[0].length) : content;
  }, [content]);
  const [loading, setLoading] = React.useState(false);
  const MD_VIEWER_MODE_KEY = 'ohpichamber:plan:md-viewer-mode';
  const [mdViewMode, setMdViewMode] = React.useState<'preview' | 'edit'>(() => {
    try {
      return localStorage.getItem(MD_VIEWER_MODE_KEY) === '"edit"' ? 'edit' : 'preview';
    } catch {
      return 'preview';
    }
  });
  const [startsEmpty, setStartsEmpty] = React.useState(false);
  const viewMode = startsEmpty ? 'edit' : mdViewMode;

  const saveMdViewMode = React.useCallback((mode: 'preview' | 'edit') => {
    setStartsEmpty(false);
    setMdViewMode(mode);
    try {
      localStorage.setItem(MD_VIEWER_MODE_KEY, JSON.stringify(mode));
    } catch {
      // ignore
    }
  }, []);
  const docRef = React.useRef<{
    key: string | null;
    target: SavedProjectPlanTarget | { filePath: string } | null;
    content: string;
    editRevision: number;
    savedRevision: number;
    runtimeKey: string;
  }>({ key: null, target: null, content: '', editRevision: 0, savedRevision: 0, runtimeKey: '' });
  const saveQueue = React.useState(createPlanSaveQueue)[0];

  // Filesystem writes keep the runtime adapter precedence the view always
  // used: the active RuntimeAPIs first, the registry as fallback.
  const writeDocument = React.useCallback(async (target: NonNullable<typeof docRef.current['target']>, text: string): Promise<void> => {
    if ('filePath' in target) {
      const files = runtimeApis.files ?? getRegisteredRuntimeAPIs()?.files;
      if (files?.writeFile) {
        const result = await files.writeFile(target.filePath, text);
        if (!result?.success) {
          throw new Error('Plan file write failed');
        }
        return;
      }
      const response = await runtimeFetch('/api/fs/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: target.filePath, content: text }),
      });
      if (!response.ok) await throwHostError(response);
      return;
    }
    const saved = await useProjectContextStore.getState().savePlan(target.projectRef, target.planId, text);
    if (!saved) {
      throw new Error('Plan save rejected: the plan no longer exists');
    }
  }, [runtimeApis.files]);
  const writeDocumentRef = React.useRef(writeDocument);
  writeDocumentRef.current = writeDocument;

  // Queue any unflushed edits. Runs on document switches and on unmount, both
  // of which cancel the debounced save — without this the last 350ms of typing
  // is silently dropped. The queue orders it behind any write already in
  // flight for the same document, and the captured runtime key stops content
  // from one host being written into another after a runtime switch.
  const scheduleSave = React.useCallback(() => {
    const doc = docRef.current;
    if (!doc.key || !doc.target || doc.editRevision <= doc.savedRevision) {
      return;
    }
    const captured = {
      key: doc.key,
      target: doc.target,
      content: doc.content,
      revision: doc.editRevision,
      runtimeKey: doc.runtimeKey,
      write: writeDocumentRef.current,
    };
    saveQueue.schedule(captured.key, captured.revision, async () => {
      if (getRuntimeKey() !== captured.runtimeKey) {
        return;
      }
      await captured.write(captured.target, captured.content);
      const current = docRef.current;
      if (current.key === captured.key) {
        current.savedRevision = Math.max(current.savedRevision, captured.revision);
        setSaveError(null);
      }
    }).catch((error) => {
      if (docRef.current.key === captured.key) {
        setSaveError(error instanceof Error ? error.message : 'Plan save failed');
      }
    });
  }, [saveQueue]);

  React.useEffect(() => {
    if (!savedPlanProjectRef || !savedPlanId) return;
    return registerOpenPlan(resolveProjectContextId(savedPlanProjectRef), savedPlanId, {
      setHeld: setHeldForMove,
      flush: async () => {
        scheduleSave();
        const doc = docRef.current;
        if (doc.key) await saveQueue.pendingFor(doc.key);
        return doc.editRevision <= doc.savedRevision;
      },
    });
  }, [savedPlanId, savedPlanProjectRef, saveQueue, scheduleSave]);

  React.useEffect(() => {
    // A plan view with no file or saved project plan has nothing to show.
    if (!targetPath && !savedPlanId) {
      scheduleSave();
      docRef.current = { key: null, target: null, content: '', editRevision: 0, savedRevision: 0, runtimeKey: '' };
      setResolvedPath(null);
      setLoadedProjectPlanId(null);
      setLoadedProjectPlanPath(null);
      setContent('');
      setLoading(false);
      return;
    }

    let cancelled = false;

    const readText = async (path: string): Promise<string> => {
      if (runtimeApis.files?.readFile) {
        const result = await runtimeApis.files.readFile(path);
        return result?.content ?? '';
      }

      const runtimeFiles = getRegisteredRuntimeAPIs()?.files;
      if (runtimeFiles?.readFile) {
        const result = await runtimeFiles.readFile(path, { optional: true });
        return result?.content ?? '';
      }

      const response = await runtimeFetch(`/api/fs/read?path=${encodeURIComponent(path)}&optional=true`, {
        // Avoid conditional requests (304 + empty body).
        cache: 'no-store',
      });
      if (!response.ok) await throwHostError(response);
      return response.text();
    };

    const run = async () => {
      scheduleSave();
      docRef.current = { key: null, target: null, content: '', editRevision: 0, savedRevision: 0, runtimeKey: '' };
      setResolvedPath(null);
      setLoadedProjectPlanId(null);
      setLoadedProjectPlanPath(null);
      setContent('');
      setSaveError(null);
      setLoadError(null);
      setStartsEmpty(false);

      if (savedPlanId && savedPlanProjectRef && savedPlanKey) {
        // A plan re-opened while its own flush is still writing must read the
        // post-write state, not race it. The queue reset afterwards is safe:
        // every write for this key has settled, and the reloaded document
        // restarts its revision counter at zero.
        await saveQueue.pendingFor(savedPlanKey);
        if (cancelled) return;
        saveQueue.reset(savedPlanKey);
        setLoading(true);
        try {
          const plan = await fetchProjectPlan(savedPlanProjectRef, savedPlanId);
          if (cancelled) return;
          if (!plan) {
            // The plan or its markdown is gone. Leave the view empty and
            // unsaveable rather than presenting an editor that would recreate
            // a document the user deleted.
            setLoadError('Plan not found');
            return;
          }
          docRef.current = {
            key: savedPlanKey,
            target: { projectRef: savedPlanProjectRef, planId: savedPlanId },
            content: plan.raw,
            editRevision: 0,
            savedRevision: 0,
            runtimeKey: activeRuntimeKey,
          };
          setContent(plan.raw);
          setStartsEmpty(plan.raw.replace(LEADING_HEADING, '').trim().length === 0);
          setLoadedProjectPlanId(savedPlanId);
          setLoadedProjectPlanPath(plan.path ?? null);
        } catch (error) {
          if (cancelled) return;
          setLoadError(error instanceof Error ? error.message : 'Plan load failed');
        } finally {
          if (!cancelled) setLoading(false);
        }
        return;
      }

      if (targetPath) {
        const fileKey = JSON.stringify(['plan-file', activeRuntimeKey, targetPath]);
        await saveQueue.pendingFor(fileKey);
        if (cancelled) return;
        saveQueue.reset(fileKey);
        setLoading(true);
        try {
          const text = await readText(targetPath);
          if (cancelled) return;
          docRef.current = {
            key: fileKey,
            target: { filePath: targetPath },
            content: text,
            editRevision: 0,
            savedRevision: 0,
            runtimeKey: activeRuntimeKey,
          };
          setResolvedPath(targetPath);
          setContent(text);
          setStartsEmpty(text.replace(LEADING_HEADING, '').trim().length === 0);
        } catch {
          if (cancelled) return;
          setResolvedPath(null);
          setContent('');
        } finally {
          if (!cancelled) setLoading(false);
        }
        return;
      }

      setResolvedPath(null);
      setContent('');
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [activeRuntimeKey, homeDirectory, runtimeApis.files, savedPlanId, savedPlanKey, savedPlanProjectRef, saveQueue, scheduleSave, sessionDirectory, targetPath]);

  // Synchronous buffer tracking: if an edit and an unmount land in the same
  // batch, the passive content effect would never run and a flush would save
  // a stale buffer. The editor echoes text it was given as a change; that echo
  // is not an edit and must not schedule a save or mark the document dirty.
  const handleContentChange = React.useCallback((next: string) => {
    if (next === docRef.current.content) return;
    docRef.current.content = next;
    docRef.current.editRevision += 1;
    setContent(next);
  }, []);

  // The debounced write and the close/switch flush go through the same queue
  // (scheduleSave), so two saves of one document can never complete out of
  // order and a flush never duplicates a debounce of the same revision.
  React.useEffect(() => {
    if (!resolvedPath && !loadedProjectPlanId) {
      return;
    }

    return afterDelay(350, scheduleSave);
  }, [content, loadedProjectPlanId, resolvedPath, scheduleSave]);

  // A plan the agent rewrote on disk must reach the open editor without a
  // reload. Its own save announces itself through the project context,
  // which this view listens to, and the poll covers an edit that announces
  // nothing. Unsaved typing wins: the check skips a dirty document.
  React.useEffect(() => {
    if (!savedPlanProjectRef || !savedPlanId || !savedPlanKey || loadedProjectPlanId !== savedPlanId) return;
    const doc = docRef.current;
    if (doc.key !== savedPlanKey) return;
    const poller = createFileContentPoller({
      readContent: async () => {
        await saveQueue.pendingFor(savedPlanKey);
        const plan = await fetchProjectPlan(savedPlanProjectRef, savedPlanId);
        if (!plan) throw new Error('Plan not found');
        return plan.raw;
      },
      getLoadedContent: () => doc.content,
      getLoadedRevision: () => doc.editRevision,
      isDirty: () => docRef.current !== doc || doc.editRevision > doc.savedRevision,
      applyContent: (raw) => {
        doc.content = raw;
        setContent(raw);
      },
    });
    let polling = false;
    let pollAgain = false;
    const poll = async () => {
      if (document.visibilityState === 'hidden') return;
      if (polling) {
        pollAgain = true;
        return;
      }
      polling = true;
      try {
        await poller.poll();
      } finally {
        polling = false;
        if (pollAgain) {
          pollAgain = false;
          void poll();
        }
      }
    };
    const release = observeProjectContext(savedPlanProjectRef, poll);
    const stopPolling = everyInterval(WATCHED_PLAN_POLL_MS, () => { void poll(); });
    return () => {
      stopPolling();
      release();
      poller.dispose();
    };
  }, [loadedProjectPlanId, savedPlanId, savedPlanKey, savedPlanProjectRef, saveQueue]);

  React.useEffect(() => {
    return () => {
      scheduleSave();
    };
  }, [scheduleSave]);

  return {
    content, handleContentChange, hasDocument, heldForMove, loadedProjectPlanId, loadedProjectPlanPath,
    loading, loadError, previewContent, resolvedPath, saveError, saveMdViewMode, viewMode,
  };
}
