import { z } from 'zod';
import type { SourceControlProjectRef } from 'ohpichamber-sdk';
import type { JsonObject } from '../shared/json-values.js';
import type { createGitLabClient } from './client.js';
import type { GitLabMappedIssue } from './mappers.js';

// external: https://docs.gitlab.com/user/permissions/ Planner is the lowest role that sets an issue's assignees.
const PLANNER_ACCESS_LEVEL = 15;

type Client = ReturnType<typeof createGitLabClient>;
type Reply = Awaited<ReturnType<Client['Projects']['show']>>;
type NumberedTarget = { projectId: string; number: number };
type Outcome = { state: string; result?: object };

interface ProjectWithRaw { project: SourceControlProjectRef }
interface ItemWriteDeps {
  client: Pick<Client, 'Issues'>;
  showProject(path: string): Promise<ProjectWithRaw>;
  requireIssue<P extends SourceControlProjectRef>(raw: Reply, project: P): GitLabMappedIssue<P>;
}

const accessEntrySchema = z.object({ access_level: z.number().int() }).nullish();
const projectPermissionsSchema = z.object({
  permissions: z.object({
    project_access: accessEntrySchema,
    group_access: accessEntrySchema,
  }).nullish(),
});

const gitlabWriteAccess = (projectRaw: JsonObject) => {
  const parsed = projectPermissionsSchema.safeParse(projectRaw);
  const permissions = parsed.success ? parsed.data.permissions : null;
  if (!permissions) return undefined;
  const levels = [permissions.project_access?.access_level, permissions.group_access?.access_level]
    .filter((level): level is number => level !== undefined);
  if (!levels.length) return undefined;
  return levels.some((level) => level >= PLANNER_ACCESS_LEVEL);
};

type ItemFlags = { writeAccess?: boolean };

export const gitlabItemFlags = <Value extends object>(value: Value, projectRaw: JsonObject): Value & ItemFlags => {
  const writeAccess = gitlabWriteAccess(projectRaw);
  return writeAccess === undefined ? value : { ...value, writeAccess };
};

export const gitlabItemWrites = (deps: ItemWriteDeps) => {
  const { client, showProject, requireIssue } = deps;

  return {
    async setIssueAssignees(payload: {
      assignees: string[]; providerTarget: NumberedTarget; targetProject: SourceControlProjectRef;
    }) {
      const { projectId, number } = payload.providerTarget;
      const ids = payload.assignees.map(Number);
      const issue = requireIssue(await client.Issues.edit(projectId, number, { assigneeIds: ids }), payload.targetProject);
      if (issue.number !== number) throw new Error('GitLab returned an unexpected issue');
      const answered = (issue.assignees ?? []).flatMap((user) => (user ? [Number(user.id)] : []));
      if (answered.length !== ids.length || !answered.every((id) => ids.includes(id))) {
        throw new Error('GitLab returned an unexpected assignee set');
      }
      return {};
    },

    async reconcileIssueAssignees(providerTarget: NumberedTarget, assignees: string[]): Promise<Outcome> {
      const { projectId, number } = providerTarget;
      const project = (await showProject(projectId)).project;
      const issue = requireIssue(await client.Issues.show(number, { projectId }), project);
      const current = (issue.assignees ?? []).flatMap((user) => (user ? [user.id] : []));
      const wanted = assignees.map(String);
      if (current.length !== wanted.length || !current.every((id) => wanted.includes(id))) return { state: 'outcome-unknown' };
      return { state: 'succeeded', result: {} };
    },
  };
};
