import React from 'react';
import { listIntegrateConflicts, type IntegrateConflict } from '@/lib/git/integrateWorktreeCommits';
import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { captureRuntimeInstance, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { isSpaceDirectory } from '@/lib/spaces/space-route';

const NONE: readonly IntegrateConflict[] = [];

export interface IntegrateConflictsSource {
  list(directory: string): Promise<IntegrateConflict[]>;
}

export interface IntegrateConflictsEnvironment {
  source: IntegrateConflictsSource;
  subscribeEvents(listener: (event: { type: string }) => void): () => void;
  subscribeRuntimeChange(listener: () => void): () => void;
  isSpace(directory: string): boolean;
}

const defaultIntegrateConflictsEnvironment: IntegrateConflictsEnvironment = {
  source: { list: listIntegrateConflicts },
  subscribeEvents: subscribeOhpichamberEvents,
  subscribeRuntimeChange: subscribeRuntimeEndpointChanged,
  isSpace: isSpaceDirectory,
};

export const useIntegrateConflicts = (
  directory: string | null | undefined,
  isGitRepo: boolean,
  environment: IntegrateConflictsEnvironment = defaultIntegrateConflictsEnvironment,
) => {
  const [loaded, setLoaded] = React.useState<{ directory: string; conflicts: readonly IntegrateConflict[] } | null>(null);
  const latest = React.useRef(0);
  const target = directory && isGitRepo && !environment.isSpace(directory) ? directory : null;

  const reload = React.useCallback(async () => {
    if (!target) return;
    const request = ++latest.current;
    const isCurrent = captureRuntimeInstance();
    const conflicts = await environment.source.list(target).catch(() => null);
    if (!conflicts || !isCurrent() || request !== latest.current) return;
    setLoaded({ directory: target, conflicts });
  }, [target, environment]);

  React.useEffect(() => {
    void reload();
    const stopEvents = environment.subscribeEvents((event) => {
      if (event.type === 'worktree-changed' || event.type === 'event-stream-ready') void reload();
    });
    const stopRuntime = environment.subscribeRuntimeChange(() => {
      latest.current += 1;
      setLoaded(null);
    });
    return () => {
      latest.current += 1;
      stopEvents();
      stopRuntime();
    };
  }, [reload, environment]);

  return { conflicts: loaded?.directory === target ? loaded.conflicts : NONE, reload };
};
