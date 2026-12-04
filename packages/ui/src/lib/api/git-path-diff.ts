import { z } from 'zod';
import { readHostError } from '../hostProblem';

export type GitPathUnavailableReason = 'path_not_found' | 'nested_repository' | 'untracked_directory';

export class GitPathUnavailableError extends Error {
  readonly reason: GitPathUnavailableReason;

  constructor(message: string, reason: GitPathUnavailableReason) {
    super(message);
    this.name = 'GitPathUnavailableError';
    this.reason = reason;
  }
}


export const gitSubmoduleStateSchema = z.object({
  headCommit: z.string().nullable(),
  indexCommit: z.string().nullable(),
  worktreeCommit: z.string().nullable(),
  hasTrackedChanges: z.boolean(),
  hasUntrackedFiles: z.boolean(),
  hasConflict: z.boolean(),
});

const gitPathUnavailableReasonSchema = z.enum(['path_not_found', 'nested_repository', 'untracked_directory']);

export async function pathDiffResponseError(response: Response): Promise<Error> {
  const hostError = await readHostError(response);
  if (response.status === 409 && hostError.reason === 'not_repository') {
    return new Error(hostError.message);
  }
  const reason = gitPathUnavailableReasonSchema.safeParse(hostError.reason);
  if (reason.success && (response.status === 404 || response.status === 422)) {
    return new GitPathUnavailableError(hostError.message, reason.data);
  }
  return hostError;
}
