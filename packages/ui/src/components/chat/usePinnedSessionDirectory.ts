import { normalizePath } from '@/lib/pathNormalization';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useSessionDirectory } from '@/sync/sync-context';
import React from 'react';
import { useProjectsStore } from '@/stores/useProjectsStore';

import { isSessionDirectoryAdmitted, resolveAdmittedLineageDirectory } from '@/sync/session-admission-rule';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { getChatsRoot, subscribeChatsRoot } from '@/lib/chatDirectories';

type PinnedSelection = { sessionId: string; directory: string | null };

export const usePinnedSessionDirectory = (selection: PinnedSelection | null): string | null => {
    const recordDirectory = useSessionDirectory(selection?.sessionId);
    const openedDirectory = selection?.directory ?? null;
    const directory = !recordDirectory || normalizePath(recordDirectory) === normalizePath(openedDirectory) ? openedDirectory : recordDirectory;
    const projects = useProjectsStore((state) => state.projects);
    const worktrees = useSessionWorktreeStore((state) => state.availableWorktreesByProject);
    React.useSyncExternalStore(subscribeChatsRoot, getChatsRoot, getChatsRoot);
    const lineageDirectory = useGlobalSessionsStore((state) => (selection?.sessionId
        ? resolveAdmittedLineageDirectory(selection.sessionId, state.entityById, (candidate) => isSessionDirectoryAdmitted(candidate, projects, worktrees))
        : null));
    return isSessionDirectoryAdmitted(directory, projects, worktrees) ? directory : lineageDirectory;
};
