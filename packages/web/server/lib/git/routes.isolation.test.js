import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { registerGitRoutes } from './routes.js';

it('keeps identity backfill, repository reads and worktree provenance local to each mounted host', async () => {
  const mount = (name, revision) => {
    const app = express();
    app.use(express.json());
    const backfillIdentities = vi.fn();
    const { createWorktree } = registerGitRoutes(app, {
      backfillIdentities,
      gitLibraries: {
        getProfiles: () => [],
        getGlobalIdentity: async () => ({ userName: name }),
        getWorktrees: async () => [{ path: '/checkout' }],
        observeWorktreeTopology: vi.fn(),
      },
      contributorProvenance: {
        readMany: async () => [{ revision, provenance: { kind: 'contributor-fork' } }],
      },
    });
    expect(createWorktree).toBeInstanceOf(Function);
    return { app, backfillIdentities, name, revision };
  };

  const hosts = [mount('Alice', 2), mount('Bob', 5)];
  await Promise.all(hosts.map(async ({ app, backfillIdentities, name, revision }) => {
    await request(app).get('/api/git/identities').expect(200, []);
    await request(app).get('/api/git/identities').expect(200, []);
    expect(backfillIdentities).toHaveBeenCalledTimes(1);
    await request(app).get('/api/git/global-identity').expect(200, { userName: name, userEmail: null });
    const response = await request(app).post('/api/git/project-worktrees').send({ directories: ['/repo'] }).expect(200);
    expect(response.body.projects[0].worktrees[0].provenance).toEqual({
      kind: 'contributor-fork', revision, trust: 'untrusted', push: 'destination-selection-required',
    });
  }));
});
