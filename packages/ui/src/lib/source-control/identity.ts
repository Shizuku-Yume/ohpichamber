import type { SourceControlProviderDescriptor, SourceControlProviderId } from './providers/descriptor';
import type { GitRemote, PageResult, SourceControlAuthAccount, SourceControlBindingRead, SourceControlIdentity, SourceControlReadContext, SourceControlRepositoryRemote } from '@/lib/api/types';

export type AliasedGitRemote = GitRemote & Pick<SourceControlRepositoryRemote, 'sshHostName'>;

export const GITHUB_SOURCE_CONTROL_IDENTITY: SourceControlIdentity = { provider: 'github', instance: 'github.com' };

export const defaultSourceControlIdentities = (descriptors: readonly SourceControlProviderDescriptor[]): SourceControlIdentity[] => (
 descriptors.flatMap((descriptor) => {
  const instance = descriptor.instances.defaultInstance;
  return instance ? [{ provider: descriptor.id, instance }] : [];
 })
);

const getRemoteAuthority = (remote: GitRemote | null | undefined): string | null => {
 const value = remote?.pushUrl?.trim() || remote?.fetchUrl?.trim();
 if (!value) return null;
 if (!value.includes('://')) {
  return value.match(/^(?:[^@/:\s]+@)?([^@/:\s]+):[^?#\s]+$/)?.[1]?.toLowerCase() ?? null;
 }
 try {
  const url = new URL(value);
  if (url.protocol === 'ssh:') {
   const authority = value.slice('ssh://'.length).split('/')[0];
   if (url.password || url.port === '0' || authority.endsWith(':') || !url.pathname
    || /[?#\\\s]/.test(value) || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(value)) return null;
  }
  return url.host.toLowerCase() || null;
 } catch {
  return null;
 }
};

const getIdentityAuthority = (identity: SourceControlIdentity): string => {
 try {
  return new URL(identity.instance.includes('://') ? identity.instance : `https://${identity.instance}`).host.toLowerCase();
 } catch {
  return identity.instance.toLowerCase();
 }
};

type SourceControlTarget = {
 identity: SourceControlIdentity;
 remote: GitRemote;
};

export const getBoundSourceControlReadContexts = (
 result: SourceControlBindingRead,
 directory: string,
 activeAccountFor: (identity: SourceControlIdentity) => string | null = () => null,
 knownIdentities: readonly SourceControlIdentity[] = [],
): SourceControlReadContext[] => {
 const registeredProviders = new Set(knownIdentities.map((identity) => identity.provider));
 const known = (provider: string) => registeredProviders.size === 0 || registeredProviders.has(provider);
 const contexts: SourceControlReadContext[] = (result.binding?.providers ?? []).filter((provider) => provider.readiness === 'ready'
  && known(provider.provider)
  && provider.endpoint?.fingerprint === result.repository.remotes.find((remote) => remote.name === provider.primaryRemote)?.fetch.fingerprint
 ).map((provider) => ({
  directory,
  repositoryId: result.repository.repositoryId,
  provider: provider.provider,
  instance: provider.instance,
  accountId: provider.accountId,
  bindingRevision: result.revision,
  primaryRemote: provider.primaryRemote,
 }));
 const boundInstances = new Set((result.binding?.providers ?? [])
  .filter((provider) => provider.readiness !== 'account-unavailable')
  .map((provider) => getSourceControlAuthKeyOf(provider)));
 const remotes = [...result.repository.remotes].sort((a, b) => (a.name === 'origin' ? -1 : b.name === 'origin' ? 1 : 0));
 for (const remote of remotes) {
  const identity = resolveSourceControlIdentity({ ...gitRemoteOf(remote), pushUrl: remote.fetch.displayUrl }, knownIdentities);
  if (!identity || boundInstances.has(getSourceControlAuthKeyOf(identity))) continue;
  const accountId = activeAccountFor(identity);
  if (!accountId) continue;
  boundInstances.add(getSourceControlAuthKeyOf(identity));
  contexts.push({
   directory,
   repositoryId: result.repository.repositoryId,
   provider: identity.provider,
   instance: identity.instance,
   accountId,
   bindingRevision: result.revision,
   primaryRemote: remote.name,
  });
 }
 return contexts;
};

const getSourceControlAuthKeyOf = (identity: SourceControlIdentity): string => `${identity.provider}:${getIdentityAuthority(identity)}`;

export const sourceControlReadContextParts = (context: SourceControlReadContext) => [
 context.provider,
 context.instance,
 context.accountId,
 context.repositoryId,
 context.bindingRevision,
 context.directory,
 context.primaryRemote,
] as const;

export const hasSameSourceControlReadContext = (
 left: SourceControlReadContext,
 right: SourceControlReadContext,
): boolean => left.provider === right.provider
&& left.instance === right.instance
&& left.accountId === right.accountId
&& left.repositoryId === right.repositoryId
&& left.bindingRevision === right.bindingRevision
&& left.directory === right.directory
 && left.primaryRemote === right.primaryRemote;

const appendMissingSourceControlItems = <T extends { number: number; project: { id: string } }>(
 items: T[],
 candidates: T[],
): T[] => {
 const itemKeys = new Set(items.map((item) => `${item.project.id}#${item.number}`));
 return [...items, ...candidates.filter((item) => !itemKeys.has(`${item.project.id}#${item.number}`))];
};

export const mergeIncompleteSourceControlPage = <T extends { number: number; project: { id: string } }>(
 previous: T[],
 next: PageResult<T>,
): T[] => {
 if (!next.incompleteProjectIds?.length) return next.items;
 const incompleteProjects = new Set(next.incompleteProjectIds);
 return appendMissingSourceControlItems(
  next.items,
  previous.filter((item) => incompleteProjects.has(item.project.id)),
 );
};

const sshIdentity = (
 traits: RemoteTraits, authority: string, alias: string | undefined, identities: readonly SourceControlIdentity[],
): SourceControlIdentity | null => {
 const host = alias?.toLowerCase() || traits.host || authority;
 if (host.endsWith('.')) return null;
 const explicit = identities.filter((candidate) => {
  const ssh = candidate.instanceSshUrl && sshInstanceTraits(candidate.instanceSshUrl);
  return ssh && ssh.host === host && ssh.port === traits.sshPort;
 });
 const key = (identity: SourceControlIdentity) => JSON.stringify([identity.provider, identity.instance]);
 const configured = new Set(identities.filter((candidate) => candidate.instanceSshUrl).map(key));
 const onHost = identities.filter((candidate) => !configured.has(key(candidate)) && instanceHost(candidate.instance) === host);
 const exact = onHost.filter((candidate) => getIdentityAuthority(candidate) === authority);
 const matches = explicit.length ? explicit : exact.length ? exact : onHost;
 return new Set(matches.map(key)).size === 1 ? matches[0] : null;
};

export const resolveSourceControlTarget = (
 remotes: AliasedGitRemote[],
 identities: readonly SourceControlIdentity[],
): SourceControlTarget | null => {
 const targets: SourceControlTarget[] = [];
 for (const remote of remotes) {
  const authority = getRemoteAuthority(remote);
  const traits = remoteTraits(remote.pushUrl?.trim() || remote.fetchUrl?.trim() || '');
  if (!authority) continue;
  const identity = traits.ssh
   ? sshIdentity(traits, authority, remote.sshHostName, identities)
   : identities.find((candidate) => getIdentityAuthority(candidate) === authority);
  if (identity) targets.push({ identity, remote });
 }
 return targets.length === 1 ? targets[0] : null;
};

export const resolveSourceControlIdentity = (
 remote: AliasedGitRemote | null | undefined,
 identities: readonly SourceControlIdentity[],
): SourceControlIdentity | null => remote
  ? resolveSourceControlTarget([remote], identities)?.identity ?? null
  : null;

export const getSourceControlBaseUrl = (identity: Pick<SourceControlIdentity, 'instance'>): string => (
 identity.instance.includes('://') ? identity.instance : `https://${identity.instance}`
);

const formatSourceControlAccountLabel = (
 identity: SourceControlIdentity,
 providerLabel: string,
 account: { user: { username: string } },
 sourceLabel: string,
): string => `${providerLabel} @${account.user.username} · ${identity.instance} · ${sourceLabel}`;

type ManagedCredentialSource = 'oauth' | 'pat' | 'cli';

export const getManagedCredentialSourceLabelKey = (
 source: ManagedCredentialSource,
): `settings.sourceControl.accountSource.${ManagedCredentialSource}` => `settings.sourceControl.accountSource.${source}`;

export const gitRemoteHost = (remoteUrl: string): string | null => {
 const value = remoteUrl.trim();
 if (!value) return null;
 const scpLike = /^[^/@]+@([^/:]+):/.exec(value);
 if (scpLike) return scpLike[1].toLowerCase();
 try {
  return new URL(value).hostname.toLowerCase() || null;
 } catch {
  return null;
 }
};

export const isSshRemoteUrl = (remoteUrl: string): boolean => {
 const value = remoteUrl.trim();
 if (/^ssh:\/\//i.test(value)) return true;
 return !value.includes('://') && /^(?:[^@/:\s]+@)?[^/:\s]+:[^\s]+$/.test(value);
};

export type RemoteTraits = { host: string | null; https: boolean; ssh: boolean; sshPort?: number; sshHostName?: string };

export const remoteTraits = (remoteUrl: string): RemoteTraits => {
 const value = remoteUrl.trim();
 const ssh = isSshRemoteUrl(value);
 let sshPort: number | undefined;
 if (ssh) {
  if (/^ssh:\/\//i.test(value)) {
   try { sshPort = Number(new URL(value).port || 22); }
   catch { sshPort = 22; }
  } else {
   sshPort = 22;
  }
 }
 const traits: RemoteTraits = { host: gitRemoteHost(value), https: value.startsWith('https://'), ssh };
 if (sshPort !== undefined) traits.sshPort = sshPort;
 return traits;
};

export const repositoryRemoteTraits = (remote: Pick<SourceControlRepositoryRemote, 'fetch' | 'sshHostName'>): RemoteTraits => {
 const traits = remoteTraits(remote.fetch.displayUrl);
 return remote.sshHostName && traits.ssh ? { ...traits, sshHostName: remote.sshHostName } : traits;
};

export const gitRemoteOf = (remote: SourceControlRepositoryRemote): AliasedGitRemote => {
 const gitRemote: AliasedGitRemote = { name: remote.name, fetchUrl: remote.fetch.displayUrl, pushUrl: remote.push.displayUrl };
 if (remote.sshHostName) gitRemote.sshHostName = remote.sshHostName;
 return gitRemote;
};

export const withRepositorySshHostNames = (remotes: GitRemote[], repository: { remotes: SourceControlRepositoryRemote[] } | null | undefined): AliasedGitRemote[] => {
 const resolved = new Map((repository?.remotes ?? []).flatMap((remote) => (remote.sshHostName ? [[remote.name, remote] as const] : [])));
 if (!resolved.size) return remotes;
 return remotes.map((remote) => {
  const match = resolved.get(remote.name);
  return match?.sshHostName && match.fetch.displayUrl === remote.fetchUrl && match.push.displayUrl === remote.pushUrl
   ? { ...remote, sshHostName: match.sshHostName }
   : remote;
 });
};

export const sshInstanceTraits = (sshUrl: string): { host: string; port: number } | null => {
 const value = sshUrl.trim();
 if (!value) return null;
 try {
  const url = new URL(value);
  if (url.protocol !== 'ssh:' || !url.hostname) return null;
  return { host: url.hostname.toLowerCase().replace(/\.$/, ''), port: Number(url.port || 22) };
 } catch {
  return null;
 }
};

export const instanceHost = (instance: string): string | null =>
 gitRemoteHost(instance.includes('://') ? instance : `https://${instance}`);

export const instanceSshHostsFrom = (identities: readonly SourceControlIdentity[]) => {
 const addresses: Record<string, string> = {};
 for (const identity of identities) {
  if (identity.instanceSshUrl) addresses[identity.instance] = identity.instanceSshUrl;
 }
 return addresses;
};

export const GLOBAL_IDENTITY_ID = 'global';

export const identityAccountConnected = (
 profile: { account?: (SourceControlIdentity & { accountId: string }) | null },
 connectedAccountIds: (account: SourceControlIdentity) => string[] | null,
): boolean => {
 const account = profile.account;
 if (!account) return true;
 const known = connectedAccountIds(account);
 return known === null || known.includes(account.accountId);
};

export const selectableIdentities = <T extends { id: string }>(
 profiles: T[],
 systemIdentity: T | null | undefined,
 isComplete: (profile: T) => boolean,
): T[] => {
 const unique = new Map<string, T>();
 if (systemIdentity) unique.set(systemIdentity.id, systemIdentity);
 for (const profile of profiles) {
  if (profile.id !== GLOBAL_IDENTITY_ID && isComplete(profile)) unique.set(profile.id, profile);
 }
 return [...unique.values()];
};

export const activeIdentityFor = <T extends { id: string; name: string; userName: string; userEmail: string; account?: { accountId: string } | null }>(
 profiles: T[],
 systemIdentity: T | null | undefined,
 author: { userName?: string | null; userEmail?: string | null } | null | undefined,
 fromAuthor: (author: { userName: string; userEmail: string }) => T,
 boundAccountId?: string | null,
): T | null => {
 const userName = author?.userName ?? '';
 const userEmail = author?.userEmail ?? '';
 if (!userName || !userEmail) return systemIdentity ?? null;
 const signedAs = (profile: T) => profile.userName === userName && profile.userEmail === userEmail;
 const systemSignedAs = Boolean(systemIdentity && signedAs(systemIdentity));
 if (boundAccountId) {
  const bound = profiles.find((profile) => profile.account?.accountId === boundAccountId && signedAs(profile));
  if (bound) return bound;
 } else if (boundAccountId === null && systemIdentity && systemSignedAs) {
  return systemIdentity;
 }
 const stored = profiles.find(signedAs);
 if (stored) return stored;
 if (systemIdentity && systemSignedAs) return systemIdentity;
 return fromAuthor({ userName, userEmail });
};

export const identityDisplayName = (
 profile: { id: string; name: string } | null | undefined,
 t: (key: 'gitView.identity.system') => string,
): string => {
 if (!profile) return '';
 return profile.id === GLOBAL_IDENTITY_ID ? t('gitView.identity.system') : profile.name;
};

export const proposeIdentityForHost = <T extends { id: string; account?: { instance: string } | null }>(
 identities: T[],
 host: string | null,
 defaultIdentityId?: string | null,
 instanceSshHosts: Readonly<Record<string, string>> = {},
): T | null => {
 const matching = host
  ? identities.find((identity) => {
   const instance = identity.account?.instance ?? '';
   if (!instance) return false;
   return instanceHost(instance) === host
    || gitRemoteHost(instanceSshHosts[instance] ?? '') === host;
  })
  : undefined;
 if (matching) return matching;
 const preferred = defaultIdentityId?.trim();
 return (preferred && identities.find((identity) => identity.id === preferred))
  || identities.find((identity) => identity.id === GLOBAL_IDENTITY_ID)
  || null;
};

type ManagedAccountOption = {
 key: string;
 reference: SourceControlIdentity & { accountId: string };
 label: string;
 source: SourceControlAuthAccount['source'];
};

export const accountUsableByIdentity = (
 account: Pick<SourceControlAuthAccount, 'source' | 'current' | 'usable'>,
 cliTransport: boolean,
): boolean => account.source !== 'cli'
 || (cliTransport && (account.usable ?? account.current));

export const unavailableAccountReason = (
 account: SourceControlIdentity & { accountId: string },
 listedAccounts: Pick<SourceControlAuthAccount, 'source' | 'current' | 'usable'>[] | null,
 cliTransport: boolean,
): 'cli-not-in-use' | 'gone' => cliTransport
 && account.accountId.includes('#cli:')
 && !listedAccounts?.some((listed) => listed.source === 'cli' && (listed.usable ?? listed.current))
  ? 'cli-not-in-use'
  : 'gone';

export const buildManagedAccountOptions = (
 identity: SourceControlIdentity,
 descriptor: Pick<SourceControlProviderDescriptor, 'label' | 'auth'>,
 accounts: SourceControlAuthAccount[],
 sourceLabel: (account: SourceControlAuthAccount) => string,
): ManagedAccountOption[] => {
 const byPerson = new Map<string, SourceControlAuthAccount>();
 for (const account of accounts) {
  if (account.status !== 'valid' || !accountUsableByIdentity(account, descriptor.auth.cliTransport)) continue;
  const key = `${account.source === 'cli' ? 'cli' : 'stored'}:${account.providerUserId}`;
  const existing = byPerson.get(key);
  if (!existing || (account.current && !existing.current)) byPerson.set(key, account);
 }
 return [...byPerson.values()].map((account) => ({
  key: JSON.stringify([identity.provider, identity.instance, account.id]),
  reference: { ...identity, accountId: account.id },
  label: formatSourceControlAccountLabel(identity, descriptor.label, account, sourceLabel(account)),
  source: account.source,
 }));
};

export const formatChangeRequestReference = (
 descriptorOrProvider?: SourceControlProviderDescriptor | SourceControlProviderId | null,
 number: number = 0,
): string => {
 if (!descriptorOrProvider || typeof descriptorOrProvider === 'string') return `#${number}`;
 return descriptorOrProvider.terminology?.sharedNumberSpace || descriptorOrProvider.terminology?.changeRequest === 'pullRequest'
  ? `#${number}`
  : `!${number}`;
};
