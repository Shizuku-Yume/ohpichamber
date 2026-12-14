import type { SourceControlJson, SourceControlJsonObject, SourceControlMutationTarget } from '../source-control/wire-types.js';
import { fieldAt, gqlPath } from './contracts.js';
import type { GitHubEnvelope, Octokit } from './contracts.js';
import { isProviderString, requireProviderArray } from './mappers.js';
import type { GitHubMutationInput, GitHubMutationTarget } from './mutations.js';

type Project = Pick<SourceControlMutationTarget['project'], 'owner' | 'name'>;
type DigestOf = <Fields extends { target: SourceControlMutationTarget }>(fields: Fields) => string;
type NameList = (value: SourceControlJson | undefined, name: string, limit: number) => string[];
type Rejected = <Result>(operation: () => Promise<Result>) => Promise<Result>;

interface LabelChange { add: string[]; remove: string[] }

export const normalizeLabels = (
  body: SourceControlJsonObject, limit: number, digestOf: DigestOf, nameList: NameList, mutationError: (message: string) => Error,
) => {
  if (body.add === undefined && body.remove === undefined) {
    const labels = nameList(body.labels, 'labels', limit);
    return { input: { labels }, digest: (target: SourceControlMutationTarget) => digestOf({ target, labels }) };
  }
  const add = nameList(body.add === undefined ? [] : body.add, 'add', limit);
  const remove = nameList(body.remove === undefined ? [] : body.remove, 'remove', limit);
  const removing = new Set(remove.map((name) => name.toLowerCase()));
  if (add.some((name) => removing.has(name.toLowerCase()))) throw mutationError('labels are invalid');
  return { input: { addLabels: add, removeLabels: remove }, digest: (target: SourceControlMutationTarget) => digestOf({ target, add, remove }) };
};

const labelChangeOf = (input: GitHubMutationInput): LabelChange => {
  if (!input.addLabels || !input.removeLabels) throw new TypeError('GitHub label change is missing');
  return { add: input.addLabels, remove: input.removeLabels };
};

const changeFromSet = (current: string[], labels: string[]): LabelChange => {
  const selected = new Set(labels.map((name) => name.toLowerCase()));
  return { add: labels, remove: current.filter((name) => !selected.has(name)) };
};

export const labelsMatch = (names: string[], input: GitHubMutationInput, sameNames: (left: string[], right: string[]) => boolean) => {
  if (input.labels !== undefined) return sameNames(names, input.labels);
  const { add, remove } = labelChangeOf(input);
  const held = new Set(names.map((name) => name.toLowerCase()));
  return add.every((name) => held.has(name.toLowerCase())) && !remove.some((name) => held.has(name.toLowerCase()));
};

export const issueLabelNames = async (octokit: Octokit, project: Project, number: number) => {
  const current = await octokit.rest.issues.listLabelsOnIssue({ owner: project.owner, repo: project.name, issue_number: number, per_page: 100 });
  const names = requireProviderArray(current?.data, 'GitHub returned an invalid label list').map((label) => fieldAt(label, 'name'));
  return names.every(isProviderString) ? names : null;
};

export const writeIssueLabels = async (octokit: Octokit, project: Project, number: number, input: GitHubMutationInput, rejected: Rejected) => {
  const issue = { owner: project.owner, repo: project.name, issue_number: number };
  if (input.labels !== undefined) {
    const labels = input.labels;
    requireProviderArray(fieldAt(await rejected(() => octokit.rest.issues.setLabels({ ...issue, labels })), 'data'), 'GitHub returned an invalid label list');
    return {};
  }
  const { add, remove } = labelChangeOf(input);
  if (add.length) {
    requireProviderArray(fieldAt(await rejected(() => octokit.rest.issues.addLabels({ ...issue, labels: add })), 'data'), 'GitHub returned an invalid label list');
  }
  let changed = add.length > 0;
  for (const name of remove) {
    try {
      await rejected(() => octokit.rest.issues.removeLabel({ ...issue, name }));
      changed = true;
    } catch (error) {
      if (fieldAt(error, 'status') === 404) continue;
      if (!changed) throw error;
      throw new Error('GitHub changed only part of the labels', { cause: error });
    }
  }
  return {};
};

interface LabelVariables { owner: string; name: string; [label: `l${number}`]: string }
type LabelIds = { id: string; labelIds: string[] };

export const writeDiscussionLabels = async (
  octokit: Octokit, project: Project, discussion: NonNullable<GitHubMutationTarget['discussion']>, input: GitHubMutationInput,
  graphqlWrite: (client: Octokit, query: string, variables: LabelVariables | LabelIds) => Promise<GitHubEnvelope['data']>,
  mutationError: (message: string, code: string, status: number) => Error,
) => {
  const current = new Map(discussion.labels.map(({ name, id }) => [name.toLowerCase(), id]));
  const change = input.labels ? changeFromSet([...current.keys()], input.labels) : labelChangeOf(input);
  const adding = change.add.filter((name) => !current.has(name.toLowerCase()));
  const remove = change.remove.flatMap((name) => current.get(name.toLowerCase()) ?? []);
  let add: string[] = [];
  if (adding.length > 0) {
    const variables: LabelVariables = { owner: project.owner, name: project.name };
    const selections = adding.map((label, index) => {
      variables[`l${index}`] = label;
      return `l${index}: label(name: $l${index}) { id name }`;
    });
    const declarations = adding.map((_label, index) => `$l${index}: String!`).join(', ');
    const data = await graphqlWrite(octokit, `query($owner: String!, $name: String!, ${declarations}) { repository(owner: $owner, name: $name) { ${selections.join(' ')} } }`, variables);
    add = adding.map((label, index) => {
      const id = gqlPath(data, 'repository', `l${index}`, 'id');
      if (!isProviderString(id)) throw mutationError(`Label ${label} does not exist in this repository`, 'SOURCE_CONTROL_MUTATION_REJECTED', 422);
      return id;
    });
  }
  if (add.length) {
    await graphqlWrite(octokit, 'mutation($id: ID!, $labelIds: [ID!]!) { addLabelsToLabelable(input: { labelableId: $id, labelIds: $labelIds }) { clientMutationId } }', { id: discussion.id, labelIds: add });
  }
  if (remove.length) {
    try {
      await graphqlWrite(octokit, 'mutation($id: ID!, $labelIds: [ID!]!) { removeLabelsFromLabelable(input: { labelableId: $id, labelIds: $labelIds }) { clientMutationId } }', { id: discussion.id, labelIds: remove });
    } catch (error) {
      if (!add.length) throw error;
      throw new Error('GitHub changed only part of the labels', { cause: error });
    }
  }
  return {};
};
