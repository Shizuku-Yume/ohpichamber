import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SourceControlReadContext } from '@ohpichamber/ui/lib/api/types';
import type { RuntimeFetchOptions } from '@ohpichamber/ui/lib/runtime-fetch';
import { createWebSourceControlAPI } from './source-control';
import { sourceControlProviderListSchema } from '@ohpichamber/ui/lib/source-control/providers/descriptor';
import { BUILT_IN_SOURCE_CONTROL_PROVIDERS } from './source-control-providers';

// The fallback is the published shape; the UI reads it through its schema.
const BUILT_IN_PARSED = sourceControlProviderListSchema.parse(BUILT_IN_SOURCE_CONTROL_PROVIDERS);

const runtimeFetchMock = vi.fn(async (_input: string, _init?: RuntimeFetchOptions): Promise<Response> => Response.json({}));

const lastInstance = (): string | null => {
  const query = runtimeFetchMock.mock.calls.at(-1)?.[1]?.query;
  return query instanceof URLSearchParams ? query.get('instance') : null;
};

afterEach(() => {
  runtimeFetchMock.mockReset();
});

const [github] = BUILT_IN_SOURCE_CONTROL_PROVIDERS;

describe('web source-control providers', () => {
  it('reads the providers the server serves', async () => {
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ providers: [{ ...github, label: 'GitHub Enterprise' }] }));
    const providers = await createWebSourceControlAPI({ fetch: runtimeFetchMock }).providers();
    expect(providers.map((provider) => [provider.id, provider.label])).toEqual([['github', 'GitHub Enterprise']]);
    expect(runtimeFetchMock).toHaveBeenCalledWith('/api/source-control/providers', { headers: { Accept: 'application/json' } });
  });

  it('answers with the built-in GitHub descriptor when the server predates the route', async () => {
    runtimeFetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    const providers = await createWebSourceControlAPI({ fetch: runtimeFetchMock }).providers();
    expect(providers).toEqual(BUILT_IN_PARSED);
    expect(providers.map((provider) => provider.id)).toEqual(['github']);
  });

  it('keeps the built-in descriptors valid against the UI schema', async () => {
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ providers: BUILT_IN_SOURCE_CONTROL_PROVIDERS }));
    await expect(createWebSourceControlAPI({ fetch: runtimeFetchMock }).providers()).resolves.toEqual(BUILT_IN_PARSED);
  });

  it('fails instead of answering an empty list when the read fails or the answer is malformed', async () => {
    const api = createWebSourceControlAPI({ fetch: runtimeFetchMock });
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ type: 'urn:ohpichamber:problem:SERVICE_UNAVAILABLE', title: 'Host operation failed', status: 503, detail: 'Providers unavailable', code: 'SERVICE_UNAVAILABLE', retryable: true }, { status: 503 }));
    await expect(api.providers()).rejects.toThrow('Providers unavailable');
    runtimeFetchMock.mockResolvedValueOnce(Response.json([BUILT_IN_SOURCE_CONTROL_PROVIDERS[0]]));
    await expect(api.providers()).rejects.toThrow();
    // Listed providers none of which can be read are not an empty list.
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ providers: [{ id: 'github', label: 'GitHub', iconId: 'github' }] }));
    await expect(api.providers()).rejects.toThrow('no readable provider');
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ providers: [] }));
    await expect(api.providers()).resolves.toEqual([]);
  });

  it('normalizes instances the way the served descriptor says', async () => {
    const api = createWebSourceControlAPI({ fetch: runtimeFetchMock });
    const context: SourceControlReadContext = {
      provider: 'github', instance: 'https://GHE.Example.com/', directory: '/repo', repositoryId: 'repo',
      accountId: 'ghe.example.com#7', bindingRevision: 1, primaryRemote: 'origin',
    };
    runtimeFetchMock.mockImplementation(async () => Response.json({ items: [], page: 1, hasMore: false }));
    await api.issuesList(context);
    expect(lastInstance()).toBe('ghe.example.com');

    // A server that describes the provider's instances as origins is followed.
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ providers: [{ ...github, instances: { ...github?.instances, format: 'origin' } }] }));
    await api.providers();
    await expect(api.issuesList({ ...context, instance: 'git@GHE.Example.com' })).rejects.toThrow('Invalid GitHub instance');
    await api.issuesList({ ...context, instance: 'https://GHE.Example.com:8443/', accountId: 'https://ghe.example.com:8443#7' });
    expect(lastInstance()).toBe('https://ghe.example.com:8443');

    // Restore the built-in description for the other suites in this process.
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ providers: BUILT_IN_SOURCE_CONTROL_PROVIDERS }));
    await api.providers();
  });

  it('reads references through the provider route and stamps each item with its provider', async () => {
    const api = createWebSourceControlAPI({ fetch: runtimeFetchMock });
    const context: SourceControlReadContext = {
      provider: 'github', instance: 'github.com', directory: '/repo', repositoryId: 'repo',
      accountId: 'github.com#7', bindingRevision: 1, primaryRemote: 'origin',
    };
    const item = {
      kind: 'issue', number: 1, title: 'Issue', url: 'https://github.com/acme/app/issues/1',
      body: '', bodyTruncated: false, createdAt: null, updatedAt: null, author: null, labels: [], commentCount: 0,
      sourceRepo: { owner: 'acme', repo: 'app', source: 'origin' }, state: 'open'
    };
    runtimeFetchMock.mockResolvedValueOnce(Response.json({ connected: true, repo: null, items: [item], cursor: null, hasMore: false, total: 1 }));
    await expect(api.references(context, { kind: 'issue' })).resolves.toMatchObject({ items: [{ ...item, provider: 'github' }] });
    expect(runtimeFetchMock.mock.calls.at(-1)?.[0]).toBe('/api/source-control/github/references');
    await expect(api.referencesAcross?.([context, { ...context, provider: 'ext-forge', instance: 'https://forge.example.com' }], { kind: 'issue' }))
      .rejects.toThrow('one provider');
  });
});
