import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { z } from 'zod';
import type { RepositoryReferenceKind } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { createDeferredSafeJSONStorage } from './utils/safeStorage';

const SOURCE_BOARD_STORAGE_KEY = 'ohpichamber.source-board';

type SourceBoardChoice = {
  projectId: string | null;
  repositoryByProject: Record<string, string>;
  allRepositoriesByProject: Record<string, boolean>;
};

const EMPTY_CHOICE: SourceBoardChoice = { projectId: null, repositoryByProject: {}, allRepositoriesByProject: {} };

type SourceBoardState = {
  choices: Record<string, SourceBoardChoice>;
  update: (patch: Partial<SourceBoardChoice>) => void;
  repositoryFocus: { kind: RepositoryReferenceKind; query: string } | null;
  focusRepositoryItem: (projectId: string, kind: RepositoryReferenceKind, query: string) => void;
  clearRepositoryFocus: () => void;
  listWidth: number | null;
  setListWidth: (width: number) => void;
};

const persistedChoice = z.object({
  projectId: z.string().nullable().catch(null),
  repositoryByProject: z.record(z.string(), z.string()).catch({}),
  allRepositoriesByProject: z.record(z.string(), z.boolean()).catch({}),
}).transform(({ projectId, repositoryByProject, allRepositoriesByProject }): SourceBoardChoice => ({
  projectId,
  repositoryByProject,
  allRepositoriesByProject,
}));

const persistedChoices = z.object({
  choices: z.record(z.string(), persistedChoice).catch({}),
  listWidth: z.number().positive().nullable().catch(null).optional(),
});

export const useSourceBoardStore = create<SourceBoardState>()(
  persist(
    (set, get) => ({
      choices: {},
      update: (patch) => set((state) => {
        const runtimeKey = getRuntimeKey();
        const current = state.choices[runtimeKey] ?? EMPTY_CHOICE;
        const repositoryByProject = { ...current.repositoryByProject, ...patch.repositoryByProject };
        const allRepositoriesByProject = { ...current.allRepositoriesByProject, ...patch.allRepositoriesByProject };
        return {
          choices: {
            ...state.choices,
            [runtimeKey]: { ...current, ...patch, repositoryByProject, allRepositoriesByProject },
          },
        };
      }),
      repositoryFocus: null,
      focusRepositoryItem: (projectId, kind, query) => {
        get().update({ projectId });
        set({ repositoryFocus: { kind, query } });
      },
      clearRepositoryFocus: () => set({ repositoryFocus: null }),
      listWidth: null,
      setListWidth: (width) => set({ listWidth: Math.round(width) }),
    }),
    {
      name: SOURCE_BOARD_STORAGE_KEY,
      storage: createDeferredSafeJSONStorage(),
      partialize: (state) => ({ choices: state.choices, listWidth: state.listWidth }),
      merge: (persisted, current) => {
        const parsed = persistedChoices.safeParse(persisted);
        return parsed.success
          ? { ...current, choices: parsed.data.choices, listWidth: parsed.data.listWidth ?? null }
          : { ...current, choices: {}, listWidth: null };
      },
    },
  ),
);

export const useSourceBoardChoice = (): SourceBoardChoice => {
  const runtimeKey = getRuntimeKey();
  return useSourceBoardStore((state) => state.choices[runtimeKey] ?? EMPTY_CHOICE);
};
