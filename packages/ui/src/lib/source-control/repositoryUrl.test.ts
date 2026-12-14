import { expect, test } from 'bun:test';
import type { GitRemote, SourceControlIdentity } from '@/lib/api/types';
import { defaultSourceControlIdentities, type AliasedGitRemote } from './identity';
import { acmeDescriptor, githubLikeDescriptor, mergeHostDescriptor } from './providers/descriptor.fixture';
import { repositoryLinkFromRemotes as linkFromRemotes } from './repositoryUrl';

const descriptors = [githubLikeDescriptor(), mergeHostDescriptor(), acmeDescriptor()];
const defaults = defaultSourceControlIdentities(descriptors);
// Remotes are recognised on the connected instances and each provider's default one.
const repositoryLinkFromRemotes = (remotes: AliasedGitRemote[], identities: SourceControlIdentity[]) => linkFromRemotes(remotes, [...identities, ...defaults], descriptors);

const remote = (name: string, fetchUrl: string, pushUrl = fetchUrl): GitRemote => ({ name, fetchUrl, pushUrl });
const link = (url: string, identities: SourceControlIdentity[] = []) => repositoryLinkFromRemotes([remote('origin', url)], identities);

test('GitHub HTTPS and SSH endpoints become browser links without an account', () => {
  for (const url of ['https://github.com/team/repo.git/', 'https://github.com/team/repo', 'git@GitHub.com:team/repo.git', 'ssh://git@github.com/team/repo.git']) {
    expect(link(url)).toEqual({ provider: 'github', url: 'https://github.com/team/repo' });
  }
});

test('Merge-host HTTPS and SSH endpoints preserve subgroups without an account', () => {
  for (const url of ['git@merge.example.com:group/sub/project.git', 'https://merge.example.com/group/sub/project.git/', 'ssh://git@merge.example.com/group/sub/project.git']) {
    expect(link(url)).toEqual({ provider: 'mergehost', url: 'https://merge.example.com/group/sub/project' });
  }
});

test('known self-hosted merge-host instances use their configured browser base', () => {
  const identities: SourceControlIdentity[] = [{ provider: 'mergehost', instance: 'https://code.example.com' }];
  expect(link('git@code.example.com:group/sub/project.git', identities)).toEqual({ provider: 'mergehost', url: 'https://code.example.com/group/sub/project' });
  expect(link('https://code.example.com/group/sub/project.git', identities)).toEqual({ provider: 'mergehost', url: 'https://code.example.com/group/sub/project' });
  expect(link('git@code.example.com:group/sub/project.git')).toBeNull();
});

test('configured instance ports and path prefixes are retained', () => {
  const identities: SourceControlIdentity[] = [{ provider: 'mergehost', instance: 'https://code.example.com:8443/mergehost' }];
  expect(link('https://code.example.com:8443/mergehost/group/project.git', identities)).toEqual({ provider: 'mergehost', url: 'https://code.example.com:8443/mergehost/group/project' });
});

test('separate SSH addresses produce web links only for SSH remotes', () => {
  const identities: SourceControlIdentity[] = [{ provider: 'github', instance: 'https://code.example.com', instanceSshUrl: 'ssh://git.example.com' }];
  for (const url of ['git@git.example.com:team/repo.git', 'ssh://git@git.example.com/team/repo.git', 'ssh://git@git.example.com:22/team/repo.git']) {
    expect(link(url, identities)).toEqual({ provider: 'github', url: 'https://code.example.com/team/repo' });
  }
  expect(link('https://git.example.com/team/repo.git', identities)).toBeNull();
});

test('unsupported hosts and malformed repository paths have no entry', () => {
  for (const url of ['', 'not a url', 'https://example.com/group/project', 'https://github.com/team', 'https://github.com/team/repo/tree/main', 'git@merge.example.com:group//repo.git', 'git@merge.example.com:group/../repo.git', 'git@merge.example.com:group/repo.git?token=secret', 'file://github.com/team/repo']) {
    expect(link(url)).toBeNull();
  }
  expect(repositoryLinkFromRemotes([], [])).toBeNull();
});

test('an SSH alias remote links to the host the server resolved it to', () => {
  const aliased = { ...remote('origin', 'git@gh-work:team/repo.git'), sshHostName: 'github.com' };
  expect(repositoryLinkFromRemotes([aliased], [])).toEqual({ provider: 'github', url: 'https://github.com/team/repo' });
  expect(repositoryLinkFromRemotes([{ ...aliased, sshHostName: 'example.invalid' }], [])).toBeNull();
  expect(link('git@gh-work:team/repo.git')).toBeNull();
});

test('origin wins across providers and fetch wins over push', () => {
  expect(repositoryLinkFromRemotes([
    remote('upstream', 'https://github.com/upstream/project.git'),
    remote('origin', 'git@merge.example.com:group/sub/project.git', 'https://github.com/fork/project.git'),
  ], [])).toEqual({ provider: 'mergehost', url: 'https://merge.example.com/group/sub/project' });
});

test('unsupported origin falls back to another recognized remote or push endpoint', () => {
  expect(repositoryLinkFromRemotes([remote('origin', 'https://example.com/team/repo'), remote('upstream', 'https://merge.example.com/group/project.git')], []))
    .toEqual({ provider: 'mergehost', url: 'https://merge.example.com/group/project' });
  expect(repositoryLinkFromRemotes([remote('origin', '', 'git@github.com:team/repo.git')], []))
    .toEqual({ provider: 'github', url: 'https://github.com/team/repo' });
});

test('a provider without nested namespaces names a project by owner and name only', () => {
  const identities: SourceControlIdentity[] = [{ provider: 'github', instance: 'ghe.example.com' }];
  expect(link('https://ghe.example.com/team/repo.git', identities)).toEqual({ provider: 'github', url: 'https://ghe.example.com/team/repo' });
  expect(link('https://ghe.example.com/team/sub/repo.git', identities)).toBeNull();
});

test('a non-default SSH port never replaces the configured browser port or prefix', () => {
  const self = { provider: 'mergehost', instance: 'https://code.example.com:8443/forge' };
  expect(link('ssh://git@code.example.com:2222/group/sub/repo.git', [self])).toEqual({
    provider: 'mergehost', url: 'https://code.example.com:8443/forge/group/sub/repo',
  });
});
