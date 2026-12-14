import {
  HostGitBranchListSchema,
  HostGitBranchMutationResultSchema,
  HostGitBranchPushStatusSchema,
  HostGitConflictDetailsSchema,
  HostGitSequencerResultSchema,
  HostGitSuccessResultSchema,
} from '@ohpichamber/agent-contract';
import type {
  GitBranch,
  GitBranchListOptions,
  GitUnpushedBranchCounts,
  GitDeleteBranchPayload,
  GitRemoveRemotePayload,
  MergeConflictDetails,
  CheckoutCommitResponse,
  CherryPickResponse,
  GitMergeResult,
  GitRebaseResult,
  RevertCommitResponse,
  ResetToCommitResponse,
} from './api/types';
import { runtimeFetch } from './runtime-fetch';
import { throwHostError } from './hostProblem';
import { API_BASE, buildUrl, completeStatusMutation } from './gitHttpRequest';

export async function getGitBranches(directory: string, options?: GitBranchListOptions): Promise<GitBranch> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches`, directory, options?.remote ? { remote: options.remote } : undefined));
  if (!response.ok) await throwHostError(response);
  return HostGitBranchListSchema.parse(await response.json());
}

export async function getGitUnpushedBranchCounts(directory: string, branches: string[]): Promise<GitUnpushedBranchCounts> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branch-push-status`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branches }),
  });
  if (!response.ok) await throwHostError(response);
  return HostGitBranchPushStatusSchema.parse(await response.json());
}

export async function deleteGitBranch(directory: string, payload: GitDeleteBranchPayload): Promise<{ success: boolean }> {
  if (!payload?.branch) {
    throw new Error('branch is required to delete a branch');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches`, directory), {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) await throwHostError(response);

  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function removeRemote(directory: string, payload: GitRemoveRemotePayload): Promise<{ success: boolean }> {
  const remote = payload?.remote?.trim();
  if (!remote) {
    throw new Error('remote is required to remove a remote');
  }

  const response = await runtimeFetch(buildUrl(`${API_BASE}/remotes`, directory), {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ remote }),
  });

  if (!response.ok) await throwHostError(response);

  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function checkoutBranch(directory: string, branch: string): Promise<{ success: boolean; branch: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/checkout`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branch }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitBranchMutationResultSchema);
}

export async function createBranch(
  directory: string,
  name: string,
  startPoint?: string
): Promise<{ success: boolean; branch: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, startPoint }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitBranchMutationResultSchema);
}

export async function renameBranch(
  directory: string,
  oldName: string,
  newName: string
): Promise<{ success: boolean; branch: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/branches/rename`, directory), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oldName, newName }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitBranchMutationResultSchema);
}

export async function rebase(
  directory: string,
  options: { onto: string }
): Promise<GitRebaseResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/rebase`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function abortRebase(directory: string): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/rebase/abort`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function merge(
  directory: string,
  options: { branch: string }
): Promise<GitMergeResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/merge`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function checkoutCommit(
  directory: string,
  hash: string
): Promise<CheckoutCommitResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/checkout-commit`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function cherryPick(
  directory: string,
  hash: string
): Promise<CherryPickResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/cherry-pick`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function revertCommit(
  directory: string,
  hash: string
): Promise<RevertCommitResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/revert-commit`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function resetToCommit(
  directory: string,
  hash: string,
  mode: 'soft' | 'mixed' | 'hard',
  force?: boolean
): Promise<ResetToCommitResponse> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/reset-to-commit`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hash, mode, force }),
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function abortMerge(directory: string): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/merge/abort`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSuccessResultSchema);
}

export async function continueRebase(directory: string): Promise<GitRebaseResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/rebase/continue`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function continueMerge(directory: string): Promise<GitMergeResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/merge/continue`, directory), {
    method: 'POST',
  });
  if (!response.ok) await throwHostError(response);
  return completeStatusMutation(directory, response, HostGitSequencerResultSchema);
}

export async function getConflictDetails(directory: string): Promise<MergeConflictDetails> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/conflict-details`, directory));
  if (!response.ok) await throwHostError(response);
  return HostGitConflictDetailsSchema.parse(await response.json());
}
