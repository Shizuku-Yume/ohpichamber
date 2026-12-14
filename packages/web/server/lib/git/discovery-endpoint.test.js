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
