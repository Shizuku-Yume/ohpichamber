import { createWorktreeRegistry } from './worktree-registry.js';
import { runGitCommandOrThrow } from './git-exec.js';

export const worktreeRegistry = createWorktreeRegistry(runGitCommandOrThrow);

export const listWorktreeEntries = worktreeRegistry.list;
