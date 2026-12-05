import React from 'react';

import type { ProjectEntry } from '@/lib/api/types';
import { normalizeProjectPath, resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useProjectsStore } from '@/stores/useProjectsStore';
import type { WorktreeMetadata } from '@/types/worktree';
import type { WorkflowProjectScope } from './project-scope';

export const resolveWorkflowProjectScope = (
  projects: ProjectEntry[],
  worktreesByProject: Map<string, WorktreeMetadata[]>,
  directory: string | null,
): WorkflowProjectScope | null => {
  const own = normalizeProjectPath(directory);
  if (!own) return null;
  const project = resolveProjectForSessionDirectory(projects, worktreesByProject, own);
  const root = normalizeProjectPath(project?.path ?? null);
  if (!root) return { directories: [own], savedDirectory: own };
  const worktrees = worktreesByProject.get(project?.path ?? '') ?? worktreesByProject.get(root) ?? [];
  const directories = new Set([root, own]);
  for (const worktree of worktrees) {
    const path = normalizeProjectPath(worktree.path);
    if (path) directories.add(path);
  }
  return { directories: [...directories], savedDirectory: root };
};

export const useWorkflowProjectScope = (directory: string | null): WorkflowProjectScope | null => {
  const projects = useProjectsStore((state) => state.projects);
  const worktreesByProject = useSessionWorktreeStore((state) => state.availableWorktreesByProject);
  return React.useMemo(() => resolveWorkflowProjectScope(projects, worktreesByProject, directory), [directory, projects, worktreesByProject]);
};

export const getWorkflowProjectScope = (directory: string | null): WorkflowProjectScope | null => resolveWorkflowProjectScope(
  useProjectsStore.getState().projects,
  useSessionWorktreeStore.getState().availableWorktreesByProject,
  directory,
);
