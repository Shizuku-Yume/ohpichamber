import { describe, expect, it } from 'vitest';
import { normalizeSshUrl, parseSshUrl, sshHostMatches } from './ssh-url.js';

describe('provider SSH addresses', () => {
  it.each([
    ['ssh://git@sshhost.example.com:2222', { host: 'sshhost.example.com', port: 2222 }],
    ['ssh://sshhost.example.com', { host: 'sshhost.example.com', port: 22 }],
    ['git@sshhost.example.com:2222', { host: 'sshhost.example.com', port: 2222 }],
    ['sshhost.example.com', { host: 'sshhost.example.com', port: 22 }],
    ['sshhost.example.com:2200', { host: 'sshhost.example.com', port: 2200 }],
    ['ssh://[::1]:2222', { host: '[::1]', port: 2222 }],
  ])('parses %s', (value, expected) => {
    expect(parseSshUrl(value)).toEqual(expected);
  });

  it.each(['http://sshhost.example.com', 'git+ssh://sshhost.example.com', 'ssh://sshhost.example.com/owner/repo', 'git@sshhost.example.com:owner/repo.git', 'sshhost.example.com:0', 'sshhost.example.com:70000', 'not a host'])('does not parse %s', (value) => {
    expect(parseSshUrl(value)).toBeNull();
  });

  it('stores one canonical address without the username or the default port', () => {
    expect(normalizeSshUrl('git@sshhost.example.com:2222')).toBe('ssh://sshhost.example.com:2222');
    expect(normalizeSshUrl('ssh://sshhost.example.com:22')).toBe('ssh://sshhost.example.com');
    expect(normalizeSshUrl('')).toBeNull();
    expect(() => normalizeSshUrl('https://sshhost.example.com')).toThrow(/SSH URL/);
  });

  it('matches a remote host and port to the configured address', () => {
    expect(sshHostMatches('ssh://sshhost.example.com:2222', 'sshhost.example.com', 2222)).toBe(true);
    expect(sshHostMatches('ssh://sshhost.example.com', 'sshhost.example.com', 22)).toBe(true);
    expect(sshHostMatches('ssh://sshhost.example.com:2222', 'sshhost.example.com', 22)).toBe(false);
    expect(sshHostMatches('ssh://sshhost.example.com', 'elsewhere.example.com', 22)).toBe(false);
  });
});
