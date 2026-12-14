import type {
  ChangeRequest,
  IssueComment,
  Project,
  SourceControlIdentity,
  SourceControlUser,
} from '@ohpichamber/ui/lib/api/types';
import { isHttpUrl } from './source-reference-link';
import { isBooleanValue, isNonEmptyString, isPositiveSafeInteger, isStringValue } from './boundary-guards';
import { isProjectOwner } from './source-control-request';

export interface SourceUserDTO {
  id: string | number;
  provider?: string;
  instance?: string;
  username?: string;
  login?: string;
  avatarUrl?: string;
  name?: string;
  email?: string;
}

export const isValidId = (value: string | number | undefined): boolean => isNonEmptyString(value) || Number.isFinite(value);
export const hasMatchingIdentity = (
  value: { provider?: string; instance?: string } | null | undefined,
  identity: SourceControlIdentity,
): boolean => value?.provider === identity.provider && value.instance === identity.instance;
const hasCompatibleIdentity = (
  value: { provider?: string; instance?: string },
  identity: SourceControlIdentity,
): boolean => value.provider === undefined && value.instance === undefined
    ? true
    : hasMatchingIdentity(value, identity);

export const parseSourceUser = (user: SourceUserDTO, identity: SourceControlIdentity): SourceControlUser => {
  const username = user?.username || user?.login;
  const validId = user && isValidId(user.id);
  if (!user || !validId || !isNonEmptyString(username)
    || !hasCompatibleIdentity(user, identity)
    || (user.avatarUrl !== undefined && !isHttpUrl(user.avatarUrl))
    || (user.name !== undefined && !isStringValue(user.name))
    || (user.email !== undefined && !isStringValue(user.email))) {
    throw new Error('Source control response contained an invalid user');
  }
  const result: SourceControlUser = { ...identity, id: String(user.id), username };
  if (user.avatarUrl) result.avatarUrl = user.avatarUrl;
  if (user.name) result.name = user.name;
  if (user.email) result.email = user.email;
  return result;
};

export const parseSourceProject = (project: Project, identity: SourceControlIdentity): Project => {
  if (!project || !isValidId(project.id) || !isProjectOwner(identity, project.owner) || !isNonEmptyString(project.name)
    || !isHttpUrl(project.url) || !hasMatchingIdentity(project, identity)
    || (project.cloneUrl !== undefined && !isNonEmptyString(project.cloneUrl))
    || (project.sshUrl !== undefined && !isNonEmptyString(project.sshUrl))
    || (project.defaultBranch !== undefined && !isNonEmptyString(project.defaultBranch))
    || (project.defaultBranchSha !== undefined && project.defaultBranchSha !== null && !isNonEmptyString(project.defaultBranchSha))
    || (project.remoteName !== undefined && project.remoteName !== null && !isNonEmptyString(project.remoteName))) {
    throw new Error('Source control response contained an invalid project');
  }
  const result: Project = { ...identity, id: String(project.id), owner: project.owner, name: project.name, url: project.url };
  if (project.cloneUrl) result.cloneUrl = project.cloneUrl;
  if (project.sshUrl) result.sshUrl = project.sshUrl;
  if (project.defaultBranch) result.defaultBranch = project.defaultBranch;
  if (project.defaultBranchSha !== undefined) result.defaultBranchSha = project.defaultBranchSha;
  if (project.remoteName !== undefined) result.remoteName = project.remoteName;
  return result;
};

export const parseSourceChangeRequest = (request: ChangeRequest, identity: SourceControlIdentity): ChangeRequest => {
  if (!request || !isValidId(request.id) || !Number.isInteger(request.number) || request.number < 1
    || !isNonEmptyString(request.title) || !isHttpUrl(request.url)
    || !['open', 'closed', 'merged'].includes(request.state)
    || !isBooleanValue(request.draft)
    || !isNonEmptyString(request.base) || !isNonEmptyString(request.head)
    || !hasMatchingIdentity(request, identity)
    || (request.body !== undefined && !isStringValue(request.body))
    || (request.headSha !== undefined && !isNonEmptyString(request.headSha))
    || (request.author !== undefined && request.author !== null && !hasMatchingIdentity(request.author, identity))
    || (request.createdAt !== undefined && !isNonEmptyString(request.createdAt))
    || (request.updatedAt !== undefined && !isNonEmptyString(request.updatedAt))
    || (request.headLabel !== undefined && !isNonEmptyString(request.headLabel))
    || (request.mergeable !== undefined && request.mergeable !== null && !isBooleanValue(request.mergeable))
    || (request.mergeableState !== undefined && request.mergeableState !== null && !isStringValue(request.mergeableState))
    || (request.labels !== undefined && (!Array.isArray(request.labels) || request.labels.some((label) => !label
      || !isNonEmptyString(label.name) || (label.color !== undefined && !isStringValue(label.color)))))
    || (request.workInProgress !== undefined && !isBooleanValue(request.workInProgress))
    || (request.private !== undefined && !isBooleanValue(request.private))
    || (request.topic !== undefined && !isStringValue(request.topic))
    || (request.hashtags !== undefined && (!Array.isArray(request.hashtags) || request.hashtags.some((tag) => !isNonEmptyString(tag))))
    || (request.revisionNumber !== undefined && !isPositiveSafeInteger(request.revisionNumber))) {
    throw new Error('Source control response contained an invalid change request');
  }
  const result: ChangeRequest = {
    ...identity,
    id: String(request.id),
    number: request.number,
    project: parseSourceProject(request.project, identity),
    title: request.title,
    url: request.url,
    state: request.state,
    draft: request.draft,
    base: request.base,
    head: request.head,
  };
  if (request.body !== undefined) result.body = request.body;
  if (request.headSha) result.headSha = request.headSha;
  if (request.author !== undefined && request.author !== null) result.author = parseSourceUser(request.author, identity);
  if (request.createdAt) result.createdAt = request.createdAt;
  if (request.updatedAt) result.updatedAt = request.updatedAt;
  if (request.headLabel) result.headLabel = request.headLabel;
  if (request.headProject !== undefined && request.headProject !== null) {
    result.headProject = parseSourceProject(request.headProject, identity);
  }
  if (request.mergeable !== undefined) result.mergeable = request.mergeable;
  if (request.mergeableState !== undefined) result.mergeableState = request.mergeableState;
  if (request.labels !== undefined) result.labels = request.labels.map((label) => ({ name: label.name, color: label.color }));
  if (request.workInProgress !== undefined) result.workInProgress = request.workInProgress;
  if (request.private !== undefined) result.private = request.private;
  if (request.topic) result.topic = request.topic;
  if (request.hashtags !== undefined) result.hashtags = [...request.hashtags];
  if (request.revisionNumber !== undefined) result.revisionNumber = request.revisionNumber;
  return result;
};

export const parseSourceComment = (comment: IssueComment, identity: SourceControlIdentity): IssueComment => {
  if (!comment || !isValidId(comment.id) || !isNonEmptyString(comment.url) || !isStringValue(comment.body)
    || !hasMatchingIdentity(comment, identity)
    || (comment.author !== undefined && comment.author !== null && !hasMatchingIdentity(comment.author, identity))
    || (comment.createdAt !== undefined && !isNonEmptyString(comment.createdAt))
    || (comment.updatedAt !== undefined && !isNonEmptyString(comment.updatedAt))
    || (comment.canUpdate !== undefined && !isBooleanValue(comment.canUpdate))
    || (comment.canDelete !== undefined && !isBooleanValue(comment.canDelete))) {
    throw new Error('Source control response contained an invalid comment');
  }
  const thread = comment.thread;
  if (thread !== undefined && (!thread || !isValidId(thread.id) || !isBooleanValue(thread.resolved)
    || !isBooleanValue(thread.resolvable) || !isBooleanValue(thread.first)
    || (thread.canResolve !== undefined && !isBooleanValue(thread.canResolve))
    || (thread.canReply !== undefined && !isBooleanValue(thread.canReply)) || (thread.outdated !== undefined && !isBooleanValue(thread.outdated)))) {
    throw new Error('Source control response contained an invalid comment thread');
  }
  const result: IssueComment = { ...identity, id: String(comment.id), url: comment.url, body: comment.body };
  if (thread) {
    result.thread = { id: String(thread.id), resolved: thread.resolved, resolvable: thread.resolvable, first: thread.first };
    if (thread.outdated === true) result.thread.outdated = true;
    if (thread.canResolve !== undefined) result.thread.canResolve = thread.canResolve;
    if (thread.canReply !== undefined) result.thread.canReply = thread.canReply;
  }
  if (comment.author) result.author = parseSourceUser(comment.author, identity);
  if (comment.createdAt) result.createdAt = comment.createdAt;
  if (comment.updatedAt) result.updatedAt = comment.updatedAt;
  if (comment.canUpdate !== undefined) result.canUpdate = comment.canUpdate;
  if (comment.canDelete !== undefined) result.canDelete = comment.canDelete;
  return result;
};
