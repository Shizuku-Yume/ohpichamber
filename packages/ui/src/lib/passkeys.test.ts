import { afterEach, expect, test } from 'bun:test';
import { fetchPasskeyStatus } from './passkeys';
import { configureRuntimeUrlResolver, getRuntimeUrlResolver, setRuntimeUrlResolver } from './runtime-url';

const originalFetch = globalThis.fetch;
const originalResolver = getRuntimeUrlResolver();

afterEach(() => {
  globalThis.fetch = originalFetch;
  setRuntimeUrlResolver(originalResolver);
});

test('distinguishes tunnel lock from a host without passkeys', async () => {
  configureRuntimeUrlResolver({ apiBaseUrl: 'http://localhost:3000' });
  globalThis.fetch = async (input) => {
    expect(String(input)).toBe('http://localhost:3000/auth/passkey/status');
    return Response.json({ enabled: false, hasPasskeys: false, passkeyCount: 0, rpID: null, tunnelLocked: true });
  };
  expect(await fetchPasskeyStatus()).toMatchObject({ enabled: false, tunnelLocked: true });
  globalThis.fetch = async () => Response.json({ enabled: false, hasPasskeys: false, passkeyCount: 0, rpID: null });
  expect(await fetchPasskeyStatus()).not.toHaveProperty('tunnelLocked');
});

test('does not turn a failed status request into a disabled passkey state', async () => {
  configureRuntimeUrlResolver({ apiBaseUrl: 'http://localhost:3000' });
  globalThis.fetch = async () => Response.json({ error: 'temporarily unavailable' }, { status: 503 });
  await expect(fetchPasskeyStatus()).rejects.toThrow();
});
