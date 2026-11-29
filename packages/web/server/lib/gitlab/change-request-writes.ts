import { z } from 'zod';
import type { SourceControlJson, SourceControlJsonObject, SourceControlMutationTarget, SourceControlProjectRef } from 'ohpichamber-sdk';
import type { MutationContextInput } from '../source-control/binding-service-contracts.js';
import type { JsonObject } from '../shared/json-values.js';
import type { createGitLabClient } from './client.js';
import type { GitLabMappedMergeRequest, GitLabMappedProject } from './mappers.js';
import type { createGitLabResourceService } from './resources.js';

type Client = ReturnType<typeof createGitLabClient>;
type MergeRequestReply = Awaited<ReturnType<Client['MergeRequests']['show']>>;
type Service = ReturnType<typeof createGitLabResourceService>;
type NumberedTarget = { projectId: string; number: number };
type Resolved = { providerTarget: NumberedTarget; target: SourceControlMutationTarget };
type RequestText = (value: SourceControlJson | undefined) => string;
type InvalidMutationContext = (message: string) => Error;
type Outcome = { state: string; result?: object };
type DigestInput = { digest: Record<string, SourceControlJson | undefined> };

// external: https://docs.gitlab.com/user/permissions/ Developer is the lowest role that rebases a merge request or changes its target branch.
const DEVELOPER_ACCESS_LEVEL = 30;

const accessEntrySchema = z.object({ access_level: z.number().int() }).nullish();
const branchPermissionsSchema = z.object({
  permissions: z.object({
    project_access: accessEntrySchema,
    group_access: accessEntrySchema,
  }).nullish(),
});

const gitlabAccessAtLeast = (projectRaw: JsonObject, minimum: number) => {
  const parsed = branchPermissionsSchema.safeParse(projectRaw);
  const permissions = parsed.success ? parsed.data.permissions : null;
  if (!permissions) return undefined;
  const levels = [permissions.project_access?.access_level, permissions.group_access?.access_level]
    .filter((level): level is number => level !== undefined);
  if (!levels.length) return undefined;
  return levels.some((level) => level >= minimum);
};

type BranchFlags = { branchWriteAccess?: boolean };

export const gitlabBranchFlags = <Value>(value: Value, projectRaw: JsonObject): Value & BranchFlags => {
  const flags: BranchFlags = {};
  const branchWriteAccess = gitlabAccessAtLeast(projectRaw, DEVELOPER_ACCESS_LEVEL);
  if (branchWriteAccess !== undefined) flags.branchWriteAccess = branchWriteAccess;
  return { ...value, ...flags };
};

interface ProjectWithRaw { project: GitLabMappedProject }
interface BranchWriteDeps {
  client: Pick<Client, 'MergeRequests'>;
  showProject(path: string): Promise<ProjectWithRaw>;
  requireMutationResponse(
    raw: MergeRequestReply, project: SourceControlProjectRef, providerTarget: NumberedTarget, expected?: SourceControlMutationTarget,
  ): GitLabMappedMergeRequest<SourceControlProjectRef>;
  requireMutationMergeRequest<P extends SourceControlProjectRef>(raw: MergeRequestReply, project: P): GitLabMappedMergeRequest<P>;
}

export const gitlabBranchWrites = (deps: BranchWriteDeps) => {
  const { client, showProject, requireMutationResponse, requireMutationMergeRequest } = deps;

  return {
    async setChangeRequestBase(payload: {
      base: string; providerTarget: NumberedTarget;
      targetProject: SourceControlProjectRef; expectedTarget: SourceControlMutationTarget;
    }) {
      const { projectId, number } = payload.providerTarget;
      const raw = await client.MergeRequests.edit(projectId, number, { targetBranch: payload.base });
      const { base: _base, ...expected } = payload.expectedTarget;
      const request = requireMutationResponse(raw, payload.targetProject, payload.providerTarget, expected);
      if (request.base !== payload.base) throw new Error('GitLab returned an unexpected merge request base');
      return {};
    },

    async reconcileChangeRequestBase(providerTarget: NumberedTarget, base: string): Promise<Outcome> {
      const { projectId, number } = providerTarget;
      const project = (await showProject(projectId)).project;
      const request = requireMutationMergeRequest(await client.MergeRequests.show(projectId, number), project);
      return request.base === base ? { state: 'succeeded', result: {} } : { state: 'outcome-unknown' };
    },

    async rebaseChangeRequest({ providerTarget }: { providerTarget: NumberedTarget }) {
      await client.MergeRequests.rebase(providerTarget.projectId, providerTarget.number);
      return {};
    },

    // external: https://docs.gitlab.com/ee/api/merge_requests.html#rebase-a-merge-request GitLab rebases in the background
    async reconcileRebaseMutation(providerTarget: NumberedTarget): Promise<Outcome> {
      const project = (await showProject(providerTarget.projectId)).project;
      requireMutationMergeRequest(await client.MergeRequests.show(providerTarget.projectId, providerTarget.number), project);
      return { state: 'outcome-unknown' };
    },
  };
};

export type ChangeRequestWriteInputs = {
  '/pr/base': DigestInput & { base: string };
  '/pr/rebase': DigestInput & { expectedHeadSha: string };
};
export type ChangeRequestWriteRoute = keyof ChangeRequestWriteInputs;

const HEAD_SHA = /^[0-9a-f]{40}$/;

const headChanged = () => Object.assign(new Error('GitLab merge request head changed'), { status: 409 });

const rebaseHead = (
  input: SourceControlJsonObject, context: MutationContextInput, requestText: RequestText, invalidMutationContext: InvalidMutationContext,
) => {
  const expectedHeadSha = requestText(input.expectedHeadSha);
  if (!HEAD_SHA.test(expectedHeadSha)) {
    throw invalidMutationContext('expectedHeadSha is required and must be a 40-character lowercase hex SHA');
  }
  if (context.target.headSha !== undefined && context.target.headSha !== expectedHeadSha) {
    throw invalidMutationContext('expectedHeadSha does not match the target head');
  }
  return expectedHeadSha;
};

export const changeRequestBaseEntry = (requestText: RequestText, invalidMutationContext: InvalidMutationContext) => ({
  kind: 'change-request-base',
  normalize: (input: SourceControlJsonObject, context: MutationContextInput) => {
    if (!context.target.number) throw invalidMutationContext('target number is required');
    const base = requestText(input.base);
    if (!base || base.length > 256) throw invalidMutationContext('base is required and must fit 256 characters');
    return { base, digest: { base } };
  },
  perform: (service: Pick<Service, 'setChangeRequestBase'>, normalized: { base: string }, resolved: Resolved) => service.setChangeRequestBase({
    base: normalized.base,
    providerTarget: resolved.providerTarget,
    targetProject: resolved.target.project,
    expectedTarget: resolved.target,
  }),
  reconcile: (service: Pick<Service, 'reconcileChangeRequestBase'>, resolved: Resolved, normalized: { base: string }) =>
    service.reconcileChangeRequestBase(resolved.providerTarget, normalized.base),
});

export const changeRequestRebaseEntry = (requestText: RequestText, invalidMutationContext: InvalidMutationContext) => ({
  kind: 'change-request-rebase',
  normalize: (input: SourceControlJsonObject, context: MutationContextInput) => {
    if (!context.target.number) throw invalidMutationContext('target number is required');
    const expectedHeadSha = rebaseHead(input, context, requestText, invalidMutationContext);
    return { expectedHeadSha, digest: { expectedHeadSha } };
  },
  perform: (service: Pick<Service, 'rebaseChangeRequest'>, normalized: DigestInput & { expectedHeadSha: string }, resolved: Resolved) => {
    if (resolved.target.headSha !== normalized.expectedHeadSha) throw headChanged();
    return service.rebaseChangeRequest({ providerTarget: resolved.providerTarget });
  },
  reconcile: (service: Pick<Service, 'reconcileRebaseMutation'>, resolved: Resolved): Outcome | Promise<Outcome> =>
    service.reconcileRebaseMutation(resolved.providerTarget),
});

export const changeRequestWriteEntries = (requestText: RequestText, invalidMutationContext: InvalidMutationContext) => ({
  '/pr/base': changeRequestBaseEntry(requestText, invalidMutationContext),
  '/pr/rebase': changeRequestRebaseEntry(requestText, invalidMutationContext),
});
