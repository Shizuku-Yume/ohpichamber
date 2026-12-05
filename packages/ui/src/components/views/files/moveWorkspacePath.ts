import { isFilesystemError } from '@/lib/api/files-errors';
import type { FilesAPI } from '@/lib/api/types';
import { beginFilePathMove } from '@/lib/filePathMoves';
import { useUIStore } from '@/stores/useUIStore';

export type WorkspacePathMoveResult = 'moved' | 'conflict' | 'failed';

export const moveWorkspacePath = async (
  files: FilesAPI,
  directories: { tabs: string; files: string } | string,
  fromPath: string,
  toPath: string,
): Promise<WorkspacePathMoveResult> => {
  const dirs = typeof directories === 'string' ? { tabs: directories, files: directories } : directories;
  if (!files.rename) return 'failed';

  const move = beginFilePathMove(fromPath);
  try {
    const result = await files.rename(fromPath, toPath);
    if (!result.success) {
      move.abort();
      return 'failed';
    }
  } catch (error) {
    move.abort();
    if (isFilesystemError(error) && error.reason === 'already-exists') return 'conflict';
    throw error;
  }

  move.commit(toPath);
  useUIStore.getState().moveContextFilePaths(dirs.tabs, fromPath, toPath, dirs.files);
  return 'moved';
};
