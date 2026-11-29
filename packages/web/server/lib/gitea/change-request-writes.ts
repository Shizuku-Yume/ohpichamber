import { isBoolean, isPlainObject } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import type { createGiteaClient } from './client.js';
import type { GiteaProject } from './mappers.js';

type Client = Pick<ReturnType<typeof createGiteaClient>, 'get' | 'patch' | 'post'>;
type Repo = Pick<GiteaProject, 'owner' | 'name'>;
type ProviderRepo = Repo & { repoId: number };
type ExistingTarget = ProviderRepo & { number: number };
type Coordinates = { number?: number | undefined; head?: string | undefined; base?: string | undefined; headSha?: string | undefined };
type Outcome = { state: string; result?: object };
const fieldsOf = (value: JsonValue | undefined): JsonObject | null => (isPlainObject(value) ? value : null);

interface BranchWriteDeps {
  client: Client;
  targetRepo(target: ProviderRepo): Repo;
  repoPath(repo: Repo): string;
  projectOfTarget(target: ProviderRepo): GiteaProject;
  requirePull(raw: JsonValue | undefined, project: GiteaProject): { number: number; base: string; headSha?: string };
  requireExpected(expected: Coordinates, actual: Coordinates, options?: { beforeWrite?: boolean }): void;
  readTargetPull(target: ExistingTarget): Promise<JsonObject>;
}

type BranchFlags = { branchWriteAccess?: boolean };

// external: https://docs.gitea.com/api/1.21/#tag/repository/operation/repoGet `permissions.push` is the viewer's right to write the repository's branches.
export const giteaBranchFlags = (repo: JsonObject): BranchFlags => {
  const push = fieldsOf(repo.permissions)?.push;
  return isBoolean(push) ? { branchWriteAccess: push } : {};
};

export const giteaBranchWrites = (deps: BranchWriteDeps) => {
  const { client, targetRepo, repoPath, projectOfTarget, requirePull, requireExpected, readTargetPull } = deps;

  return {
    async setChangeRequestBase({ providerTarget, base, expectedTarget }: {
      providerTarget: ExistingTarget; base: string; expectedTarget: Coordinates;
    }) {
      const raw = await client.patch(`${repoPath(targetRepo(providerTarget))}/pulls/${providerTarget.number}`, { base });
      const request = requirePull(raw, projectOfTarget(providerTarget));
      requireExpected({ number: expectedTarget.number }, request);
      if (request.base !== base) throw new Error('Gitea returned an unexpected pull request base');
      return {};
    },

    async reconcileChangeRequestBase(providerTarget: ExistingTarget, base: string): Promise<Outcome> {
      const current = requirePull(await readTargetPull(providerTarget), projectOfTarget(providerTarget));
      return current.base === base ? { state: 'succeeded', result: {} } : { state: 'outcome-unknown' };
    },

    // external: https://docs.gitea.com/api/1.21/#tag/repository/operation/repoUpdatePullRequest Gitea's update takes no head SHA
    async updateChangeRequestBranch({ providerTarget, expectedHeadSha, expectedTarget }: {
      providerTarget: ExistingTarget; expectedHeadSha: string; expectedTarget: Coordinates;
    }) {
      const current = requirePull(await readTargetPull(providerTarget), projectOfTarget(providerTarget));
      requireExpected({ number: expectedTarget.number, headSha: expectedHeadSha }, current, { beforeWrite: true });
      await client.post(`${repoPath(targetRepo(providerTarget))}/pulls/${providerTarget.number}/update?style=merge`);
      return {};
    },

    async reconcileChangeRequestBranch(providerTarget: ExistingTarget, _expectedHeadSha: string): Promise<Outcome> {
      await readTargetPull(providerTarget);
      return { state: 'outcome-unknown' };
    },
  };
};
