import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';
import { fetchExtensionQuotaProviders } from './extensionProviders';

let respond: () => Response = () => Response.json({ extensions: [] });

beforeEach(() => {
  installFakeRuntimeFetch(async () => respond());
});

afterEach(() => {
  respond = () => Response.json({ extensions: [] });
  resetFakeRuntimeFetch();
});

describe('extension usage providers', () => {
  test('reads the Host provider list through the runtime transport', async () => {
    respond = () => Response.json({
      extensions: [{ id: 'ext-acme', name: 'Acme', icon: 'meter', guestId: 'acme', providers: [] }],
    });
    expect(await fetchExtensionQuotaProviders()).toEqual([
      { id: 'ext-acme', name: 'Acme', icon: 'meter', guestId: 'acme', providers: [] },
    ]);
  });

  test('reads the Host problem detail into the thrown error', async () => {
    const problem = {
      type: 'urn:ohpichamber:problem:SERVICE_UNAVAILABLE',
      title: 'Host operation failed',
      status: 503,
      detail: 'Guest services are unavailable',
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
    };
    respond = () => new Response(JSON.stringify(problem), { status: 503, headers: { 'content-type': 'application/problem+json' } });
    await expect(fetchExtensionQuotaProviders()).rejects.toThrow('Guest services are unavailable');
  });
});
