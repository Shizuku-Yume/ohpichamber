import { describe, expect, it } from 'vitest';

describe('lazy-loaded route module exports', () => {
  it.each([
    ['./git/integrate-service.js', ['computeIntegratePlan']],
    ['./git/branches.js', ['createBranch']],
    ['./git/identity-storage.js', ['deleteProfile']],
    ['./git/repository-reads.js', ['getCommitSummaries']],
    ['./git/stash.js', ['listStashes']],
    ['./quota/index.js', ['fetchQuotaForProvider', 'listConfiguredQuotaProviders']],
    ['./walkthrough/index.js', ['getRepositoryRootFor']],
  ])('%s keeps the exports its routes load dynamically', async (specifier, names) => {
    const routeModule = await import(specifier);

    for (const name of names) {
      expect(routeModule[name], `${specifier} must export ${name}`).toBeDefined();
    }
  });
});
