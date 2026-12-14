import type {
  MergeChangeRequestInput,
  DiscussionCloseReason,
  ReviewChangeRequestInput,
  SetDiscussionStateInput,
  SetStateInput,
  IssueCloseReason,
  SourceControlIdentity,
  SourceControlCreateMutationTarget,
  SourceControlExistingMutationTarget,
  SourceControlExpectedMutationTarget,
  SourceControlMutationContext,
  SourceControlReadContext,
} from '@ohpichamber/ui/lib/api/types';
import { SourceControlInstanceOtherProviderError } from '@ohpichamber/ui/lib/api/types';
import type { RuntimeFetchOptions } from '@ohpichamber/ui/lib/runtime-fetch';
import { hostProblemDetailString, readHostError, type HostRequestError } from '@ohpichamber/ui/lib/hostProblem';
import type { SourceControlProviderDescriptor } from '@ohpichamber/ui/lib/source-control/providers/descriptor';
import { BUILT_IN_SOURCE_CONTROL_PROVIDERS, providerPath } from './source-control-providers';
import { isNonEmptyString, isStringValue, type BoundaryScalar } from './boundary-guards';

export class SourceControlRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

export type MutationBody<TTarget extends SourceControlExpectedMutationTarget = SourceControlExpectedMutationTarget> = SourceControlMutationContext<TTarget>;

export interface CreateBody extends MutationBody<SourceControlCreateMutationTarget> {
  title: string;
  body?: string;
  draft?: boolean;
  remote?: string;
  headRemote?: string;
}

export interface UpdateBody extends MutationBody<SourceControlExistingMutationTarget> {
  title: string;
  body?: string;
}

export type ReviewBody = MutationBody<SourceControlExistingMutationTarget> & { body?: string } & (
  | { verdict: NonNullable<ReviewChangeRequestInput['verdict']> }
  | { votes: Record<string, number>; publishDrafts?: boolean }
);

export type SourceControlFetch = (input: string, init?: RuntimeFetchOptions) => Promise<Response>;
type PostBody =
  | { flowId: string }
  | { token: string; username?: string }
  | { sshUrl: string | null }
  | { accountId: string }
  | { disabled: boolean }
  | { sshUrl: string | null }
  | CreateBody
  | UpdateBody
  | (MutationBody<SourceControlExistingMutationTarget> & { method: MergeChangeRequestInput['method']; cancel?: boolean })
  | (MutationBody<SourceControlExistingMutationTarget> & { body: string })
  | (MutationBody<SourceControlExistingMutationTarget> & { threadId: string; body: string })
  | (MutationBody<SourceControlExistingMutationTarget> & { threadId: string; resolved: boolean })
  | (MutationBody<SourceControlExistingMutationTarget> & { state: SetStateInput['state']; reason?: IssueCloseReason })
  | (MutationBody<SourceControlExistingMutationTarget> & { labels: string[] })
  | (MutationBody<SourceControlExistingMutationTarget> & { assignees: string[] })
  | (MutationBody<SourceControlExistingMutationTarget> & { reviewers: string[] })
  | (MutationBody<SourceControlExistingMutationTarget> & { body: string; replyTo?: string })
  | (MutationBody<SourceControlExistingMutationTarget> & { state: SetDiscussionStateInput['state']; reason?: DiscussionCloseReason })
  | (MutationBody<SourceControlExistingMutationTarget> & { commentId: string; answer: boolean })
  | (MutationBody<SourceControlExistingMutationTarget> & { commentId: string; body: string })
  | (MutationBody<SourceControlExistingMutationTarget> & { commentId: string })
  | (MutationBody<SourceControlExistingMutationTarget> & { reviewId?: string; message?: string; dismissed?: boolean })
  | ReviewBody
  | (MutationBody<SourceControlExistingMutationTarget> & { base: string })
  | (MutationBody<SourceControlExistingMutationTarget> & { expectedHeadSha: string })
  | MutationBody;

type InstanceFormat = SourceControlProviderDescriptor['instances']['format'];
const providerInstances = new Map<string, { format: InstanceFormat; label: string; pathStyle: boolean }>();

export const rememberProviderInstances = (descriptors: ReadonlyArray<Pick<SourceControlProviderDescriptor, 'id' | 'label' | 'instances' | 'repository'>>): void => {
  for (const descriptor of descriptors) {
    providerInstances.set(descriptor.id, {
      format: descriptor.instances.format, label: descriptor.label, pathStyle: descriptor.repository.pathStyle === 'path',
    });
  }
};

export const isProjectOwner = (identity: SourceControlIdentity, owner: BoundaryScalar): owner is string => (
  isStringValue(owner)
  && (owner.trim().length > 0 || (owner === '' && providerInstances.get(identity.provider)?.pathStyle !== false))
);
rememberProviderInstances(BUILT_IN_SOURCE_CONTROL_PROVIDERS);

export const providerLabel = (identity: SourceControlIdentity): string => providerInstances.get(identity.provider)?.label ?? identity.provider;

const normalizeOriginInstance = (identity: SourceControlIdentity): SourceControlIdentity => {
  const raw = identity.instance.trim();
  let url: URL;
  try {
    url = new URL(raw.includes('://') ? raw : `https://${raw}`);
  } catch {
    throw new Error(`Invalid source control instance: ${identity.instance}`);
  }
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname.toLowerCase());
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) {
    throw new Error(`Invalid ${providerLabel(identity)} instance: ${identity.instance}`);
  }
  return { provider: identity.provider, instance: url.origin };
};

const normalizeHostInstance = (identity: SourceControlIdentity): SourceControlIdentity => {
  const value = identity.instance.trim().toLowerCase().replace(/\.$/, '');
  let host = value;
  if (value.includes('://')) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
        || (url.pathname && url.pathname !== '/')) {
        throw new Error(`Invalid ${providerLabel(identity)} instance: ${identity.instance}`);
      }
      host = url.hostname.toLowerCase().replace(/\.$/, '');
    } catch {
      throw new Error(`Invalid ${providerLabel(identity)} instance: ${identity.instance}`);
    }
  }
  return { provider: identity.provider, instance: host };
};

export const normalizeIdentity = (identity: SourceControlIdentity): SourceControlIdentity => {
  const normalized = (providerInstances.get(identity.provider)?.format ?? 'origin') === 'host'
    ? normalizeHostInstance(identity)
    : normalizeOriginInstance(identity);
  const result: SourceControlIdentity = identity.instanceSshUrl?.trim()
    ? { ...normalized, instanceSshUrl: identity.instanceSshUrl.trim() }
    : normalized;
  const aliases = Array.isArray(identity.instanceAliases) ? identity.instanceAliases.filter(isNonEmptyString) : [];
  return aliases.length ? { ...result, instanceAliases: aliases } : result;
};

export const sourceControlRequestError = (hostError: HostRequestError): SourceControlRequestError => new SourceControlRequestError(hostError.message, hostError.reason);

export const throwSourceControlRequest = async (response: Response): Promise<never> => {
  throw sourceControlRequestError(await readHostError(response));
};

export const request = async <TResult>(
  fetch: SourceControlFetch,
  identity: SourceControlIdentity,
  path: string,
  init: RequestInit = {},
  query?: URLSearchParams,
): Promise<TResult> => {
  const normalized = normalizeIdentity(identity);
  const response = await fetch(providerPath(normalized, path), {
    ...init,
    query: new URLSearchParams([
      ['instance', normalized.instance],
      ...(query ? Array.from(query.entries()) : []),
    ]),
    headers: { Accept: 'application/json', ...init.headers },
  });
  if (!response.ok) {
    const hostError = await readHostError(response);
    const ownerProvider = hostProblemDetailString(hostError.problem, 'provider');
    if (hostError.reason === 'SOURCE_CONTROL_INSTANCE_OTHER_PROVIDER' && ownerProvider !== undefined) {
      throw new SourceControlInstanceOtherProviderError(hostError.message, ownerProvider);
    }
    throw sourceControlRequestError(hostError);
  }
  return await response.json();
};

export const boundReadQuery = (context: SourceControlReadContext): URLSearchParams => {
  const query = new URLSearchParams({
    directory: context.directory,
    repositoryId: context.repositoryId,
    accountId: context.accountId,
    bindingRevision: String(context.bindingRevision),
    primaryRemote: context.primaryRemote,
  });
  if (context.linked) query.set('linked', '1');
  return query;
};

export const post = <TResult>(
  fetch: SourceControlFetch,
  identity: SourceControlIdentity,
  path: string,
  body: PostBody,
): Promise<TResult> => request<TResult>(fetch, identity, path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
