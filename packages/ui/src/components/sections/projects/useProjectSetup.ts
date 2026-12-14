import React from 'react';
import {
  fetchProjectSetup,
  updateProjectSetup,
  updateSharedProjectSetup,
  type ProjectRef,
  type ProjectSetup,
} from '@/lib/ohpichamberConfig';
import { PROJECT_ACTIONS_UPDATED_EVENT } from '@/lib/projectActions';
import type { ProjectSetupWriters } from './projectSetupModel';

type ProjectSetupLoad =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; setup: ProjectSetup };

export type ProjectSetupState = {
  load: ProjectSetupLoad;
  reload: () => Promise<void>;
  write: ProjectSetupWriters;
};

export const useProjectSetup = (projectRef: ProjectRef): ProjectSetupState => {
  const [result, setResult] = React.useState<{ project: ProjectRef; load: ProjectSetupLoad }>();
  const requestRef = React.useRef(0);
  const shownProject = React.useRef<ProjectRef | null>(null);

  const reload = React.useCallback(async () => {
    const project = shownProject.current;
    if (!project) return;
    const request = ++requestRef.current;
    try {
      const setup = await fetchProjectSetup(project);
      if (request === requestRef.current) setResult({ project, load: { state: 'ready', setup } });
    } catch {
      if (request === requestRef.current) setResult({ project, load: { state: 'failed' } });
    }
  }, []);

  React.useLayoutEffect(() => {
    shownProject.current = projectRef;
    void reload();
    return () => {
      shownProject.current = null;
      requestRef.current += 1;
    };
  }, [projectRef, reload]);

  const write = React.useMemo<ProjectSetupWriters>(() => {
    const notifyActions = (ok: boolean): boolean => {
      if (ok && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(PROJECT_ACTIONS_UPDATED_EVENT, { detail: { projectId: projectRef.id } }));
      }
      return ok;
    };
    return {
      personalActions: async (projectActions) => notifyActions(await updateProjectSetup(projectRef, { projectActions })),
      sharedActions: async (projectActions) => notifyActions((await updateSharedProjectSetup(projectRef, { projectActions })) !== null),
      hiddenSharedActionIds: async (ids) => notifyActions(await updateProjectSetup(projectRef, { hiddenSharedActionIds: ids })),
      personalCommands: (setupWorktree) => updateProjectSetup(projectRef, { setupWorktree }),
      sharedCommands: async (setupWorktree) => (await updateSharedProjectSetup(projectRef, { setupWorktree })) !== null,
      personalTeardownCommands: (teardownWorktree) => updateProjectSetup(projectRef, { teardownWorktree }),
      sharedTeardownCommands: async (teardownWorktree) => (await updateSharedProjectSetup(projectRef, { teardownWorktree })) !== null,
    };
  }, [projectRef]);

  return { load: result?.project === projectRef ? result.load : { state: 'loading' }, reload, write };
};
