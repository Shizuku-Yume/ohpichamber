import { expect, it } from 'vitest';
import { normalizeDiscoveryEndpoint, resolveGitRelativeEndpoint } from './discovery-endpoint.js';

it('preserves an interior underscore in an SCP alias through sibling discovery', () => {
  const parent = 'git@Team_Mirror:owner/parent.git';
  expect(normalizeDiscoveryEndpoint(parent)).toMatchObject({ kind: 'ssh', host: 'team_mirror' });
  expect(resolveGitRelativeEndpoint('../child.git', parent)).toMatchObject({
    endpoint: 'git@team_mirror:owner/child.git',
    relationship: { sameHost: true, path: 'sibling' },
  });
  expect(resolveGitRelativeEndpoint('git@team-mirror:owner/child.git', parent).relationship.sameHost).toBe(false);
});

it.each(['_host', 'host_', '-oProxyCommand=x', 'a b', 'a@b', 'a\\b', 'a\nb'])('rejects invalid alias %j', (alias) => {
  expect(() => normalizeDiscoveryEndpoint(`git@${alias}:owner/child.git`)).toThrow();
});

it.each(['-option', '../escape', 'owner/%2e%2e/escape', 'owner/path?secret', 'owner/file\\name'])('still rejects unsafe SCP path %j', (file) => {
  expect(() => normalizeDiscoveryEndpoint(`git@team_mirror:${file}`)).toThrow();
});

it('inherits the SSH user and port only for a relative endpoint', () => {
  const parent = 'ssh://git@Code.example.org:2222/team/parent.git';
  expect(resolveGitRelativeEndpoint('../child.git', parent)).toMatchObject({
    endpoint: 'ssh://git@code.example.org:2222/team/child.git', port: '2222',
    relationship: { sameHost: true, samePort: true, path: 'sibling' },
  });
  for (const url of ['ssh://other@code.example.org:2200/team/child.git', 'ssh://other@code.example.org/team/child.git']) {
    expect(resolveGitRelativeEndpoint(url, parent)).toMatchObject({
      endpoint: url, relationship: { sameHost: true, samePort: false },
    });
  }
  const separate = resolveGitRelativeEndpoint('ssh://other@elsewhere.example.org:2222/team/child.git', parent);
  expect(separate.endpoint).toBe('ssh://other@elsewhere.example.org:2222/team/child.git');
  expect(separate.relationship.sameHost).toBe(false);
});

it('recognizes an explicit default SSH port while preserving the actual endpoint', () => {
  const url = 'ssh://git@code.example.org:22/team/child.git';
  expect(resolveGitRelativeEndpoint(url, 'git@code.example.org:team/parent.git')).toMatchObject({
    endpoint: url, port: '22', relationship: { sameHost: true, samePort: true },
  });
});

it.each([
  'ssh://git@code.example.org:/team/repo', 'ssh://git@code.example.org:0/team/repo',
  'ssh://git@code.example.org:65536/team/repo', 'ssh://git:password@code.example.org:2222/team/repo',
  'ssh://git@code.example.org:2222/team/../repo', 'ssh://git@code.example.org:2222/team/%2e%2e/repo',
  'ssh://git@code.example.org:2222/team/repo?', 'ssh://git@code.example.org:2222/team/repo#',
])('refuses unsafe or ambiguous SSH URLs: %s', (value) => {
  expect(() => normalizeDiscoveryEndpoint(value)).toThrow(expect.objectContaining({ code: 'INVALID_GIT_DISCOVERY_ENDPOINT' }));
});
