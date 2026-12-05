import fs from 'fs';
import os from 'os';
import path from 'path';
import type { WorktreeProjectContext } from './service-contracts.js';
import { createProjectIdFromPath } from '../projects/project-id.js';
import { derivePrimaryWorktreeRootFromGitDir } from './repository-reads.js';
import { errorField, readProjectWorktreeDirectory, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { normalizeGitOutputPath } from './output-path.js';
import { resolveWorktreeDirectory } from './worktree-directory.js';

const fsp = fs.promises;

export const getOhPiChamberDataPath = () => (
  process.env.OHPICHAMBER_DATA_DIR
    ? path.resolve(process.env.OHPICHAMBER_DATA_DIR)
    : path.join(os.homedir(), '.config', 'ohpichamber')
);

export const checkPathExists = async (targetPath: string) => {
  try {
    await fsp.stat(targetPath);
    return true;
  } catch {
    return false;
  }
};



const ensureRepositoryRootCommitId = async (primaryWorktree: string) => {
  const gitDir = path.join(primaryWorktree, '.git');
  const idFile = path.join(gitDir, 'opencode');
  let existing = '';
  try {
    existing = (await fsp.readFile(idFile, 'utf8')).trim();
  } catch (error) {
    if (errorField(error, 'code') !== 'ENOENT' && errorField(error, 'code') !== 'ENOTDIR') {
      throw new Error('Failed to read the repository root-commit marker', { cause: error });
    }
  }
  if (existing) {
    return existing;
  }

  const rootsResult = await runGitCommandOrThrow(
    primaryWorktree,
    ['rev-list', '--max-parents=0', '--all'],
    'Failed to resolve repository roots'
  );

  const roots = rootsResult.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));

  const projectId = roots[0] || '';
  if (!projectId) {
    throw new Error('Failed to derive repository root-commit ID');
  }

  try {
    await fsp.mkdir(gitDir, { recursive: true });
    await fsp.writeFile(idFile, projectId, 'utf8');
  } catch (error) {
    throw new Error('Failed to persist the repository root-commit marker', { cause: error });
  }

  return projectId;
};

export const resolveWorktreeProjectContext = async (
  directory: string,
  options: { tolerateWorktreeRootConfigError?: boolean } = {},
): Promise<WorktreeProjectContext> => {
  const tolerateWorktreeRootConfigError = options?.tolerateWorktreeRootConfigError === true;
  const directoryPath = normalizeDirectoryPath(directory);
  if (!directoryPath) {
    throw new Error('Directory is required');
  }

  const topResult = await runGitCommand(directoryPath, ['rev-parse', '--show-toplevel']);
  const sandbox = topResult.success
    ? path.resolve(directoryPath, normalizeGitOutputPath(topResult.stdout.trim()))
    : directoryPath;

  const commonResult = await runGitCommandOrThrow(
    sandbox,
    ['rev-parse', '--git-common-dir'],
    'Failed to resolve git common directory',
  );
  const commonDir = path.resolve(sandbox, normalizeGitOutputPath(commonResult.stdout.trim()));
  const primaryWorktree = derivePrimaryWorktreeRootFromGitDir(commonDir) || sandbox;
  const projectID = await ensureRepositoryRootCommitId(primaryWorktree);
  const projectConfigID = createProjectIdFromPath(primaryWorktree);
  const defaultWorktreeRoot = path.join(getOhPiChamberDataPath(), 'worktree', projectID);
  let configuredWorktreeRoot: string | null = null;
  try {
    const readWorktreeDirectoryOverride = readProjectWorktreeDirectory();
    if (readWorktreeDirectoryOverride) {
      configuredWorktreeRoot = resolveWorktreeDirectory(
        await readWorktreeDirectoryOverride(projectConfigID),
        primaryWorktree,
      );
    }
  } catch (error) {
    if (!tolerateWorktreeRootConfigError) {
      throw error;
    }
    console.warn(
      'Failed to read the project worktreeDirectory setting; using the Host data-dir worktree root:',
      error instanceof Error ? error.message : String(error),
    );
  }
  const worktreeRoot = configuredWorktreeRoot || defaultWorktreeRoot;

  return {
    projectID,
    sandbox,
    primaryWorktree,
    worktreeRoot,
    defaultWorktreeRoot,
  };
};