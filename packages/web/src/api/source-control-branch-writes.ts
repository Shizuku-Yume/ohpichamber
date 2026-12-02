import { mutationBody, normalizeIdentity, parseEmptyMutationResult, parseMutationReceipt, post, type MutationReceiptDTO } from './source-control';
import type { RebaseChangeRequestInput, SetChangeRequestBaseInput, UpdateChangeRequestBranchInput } from '@ohpichamber/ui/lib/source-control/branch-writes';
import type {
  SourceControlEmptyMutationResult,
  SourceControlExistingMutationTarget,
  SourceControlMutationContext,
  SourceControlMutationReceipt,
} from '@ohpichamber/ui/lib/source-control/types';

type BranchWriteFields = { base: string } | { expectedHeadSha: string };

type Write = (
  fetch: Parameters<typeof post>[0],
  path: string,
  payload: SourceControlMutationContext<SourceControlExistingMutationTarget>,
  fields: BranchWriteFields,
) => Promise<SourceControlMutationReceipt<SourceControlEmptyMutationResult>>;

const write: Write = async (fetch, path, payload, fields) => {
  const identity = normalizeIdentity(payload);
  const result = await post<MutationReceiptDTO>(fetch, identity, path, { ...mutationBody(payload, identity, 'existing'), ...fields });
  return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
};

type BranchWriteFlags = { branchWriteAccess?: boolean };

export const branchWriteFlags = (payload: BranchWriteFlags): BranchWriteFlags => {
  const value = payload.branchWriteAccess;
  if (value === undefined) return {};
  if (Object.prototype.toString.call(value) !== '[object Boolean]') {
    throw new Error('Source control response contained an invalid branch write access');
  }
  return { branchWriteAccess: value };
};

export const createBranchWrites = (fetch: Parameters<typeof post>[0]) => ({
  changeRequestSetBase: (payload: SetChangeRequestBaseInput) => write(fetch, '/pr/base', payload, { base: payload.base }),
  changeRequestUpdateBranch: (payload: UpdateChangeRequestBranchInput) => write(fetch, '/pr/update-branch', payload, { expectedHeadSha: payload.expectedHeadSha }),
  changeRequestRebase: (payload: RebaseChangeRequestInput) => write(fetch, '/pr/rebase', payload, { expectedHeadSha: payload.expectedHeadSha }),
});
