import { describe, expect, it, vi } from 'vitest';
import { createTrackedItemReaders } from './readers.js';

describe('tracked item readers', () => {
  it('reads change requests and issues through the provider-neutral reader', async () => {
    const readLiveSummaries = vi.fn(async () => ({ connected: true, summaries: [{ number: 3 }], issueSummaries: [{ number: 4 }] }));
    const readers = createTrackedItemReaders({ readLiveSummaries });
    await expect(readers.sourceControl({
      provider: 'ext-forge', instance: 'https://forge.example.com', accountId: 'acc', pulls: [{ owner: 'g', repo: 'r', number: 3 }], issues: [],
    })).resolves.toEqual({ status: 'ok', pulls: [{ number: 3 }], issues: [{ number: 4 }], discussions: [] });
    expect(readLiveSummaries).toHaveBeenCalledWith({
      provider: 'ext-forge', instance: 'https://forge.example.com', accountId: 'acc', refs: [{ owner: 'g', repo: 'r', number: 3 }], issueRefs: [], discussionRefs: [], details: false,
    });
  });

  it('says why a provider cannot answer: no account, or its own status', async () => {
    const answer = (result) => createTrackedItemReaders({ readLiveSummaries: async () => result })
      .sourceControl({ provider: 'github', instance: 'github.com', pulls: [], issues: [] });
    await expect(answer({ connected: false })).resolves.toEqual({ status: 'disconnected' });
    // GitHub's per-host rate limit and refused token come back as a status.
    await expect(answer({ connected: true, status: 'unavailable' })).resolves.toEqual({ status: 'unavailable' });
    await expect(answer({ connected: true, status: 'unavailable', retryAfterMs: 5000 })).resolves.toEqual({ status: 'unavailable', retryAfterMs: 5000 });
    await expect(answer({ connected: true, status: 'disconnected' })).resolves.toEqual({ status: 'disconnected' });
    await expect(createTrackedItemReaders({}).sourceControl({ provider: 'github', pulls: [], issues: [] }))
      .resolves.toEqual({ status: 'disconnected' });
  });
});
