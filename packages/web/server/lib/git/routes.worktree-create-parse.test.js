import { beforeEach, describe, expect, it, vi } from 'vitest';

const gitLibraries = {
  validateWorktreeCreate: vi.fn(),
  previewWorktreeCreate: vi.fn(),
  createWorktree: vi.fn(),
  markGeneratedBranchName: vi.fn(),
  seedBranchTaskTitle: vi.fn(),
  getRepositoryRemoteUrls: vi.fn(),
};

const { registerGitRoutes: registerGitRoutesWithDependencies } = await import('./routes.js');

const registerGitRoutes = (app, options = {}) => registerGitRoutesWithDependencies(app, { gitLibraries, ...options });

const createRouteRegistry = () => {
  const routes = new Map();

  return {
    app: {
      get(routePath, handler) {
        routes.set(`GET ${routePath}`, handler);
      },
      post(routePath, handler) {
        routes.set(`POST ${routePath}`, handler);
      },
      put(routePath, handler) {
        routes.set(`PUT ${routePath}`, handler);
      },
      delete(routePath, handler) {
        routes.set(`DELETE ${routePath}`, handler);
      },
    },
    getRoute(method, routePath) {
      return routes.get(`${method} ${routePath}`);
    },
  };
};

const createMockResponse = () => {
  let statusCode = 200;
  let body = null;
  let contentType = null;

  return {
    status(code) {
      statusCode = code;
      return this;
    },
    set() {
      return this;
    },
    header(name, value) {
      if (String(name).toLowerCase() === 'content-type') contentType = value;
      return this;
    },
    type(value) {
      contentType = value;
      return this;
    },
    json(payload) {
      body = payload;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    get contentType() {
      return contentType;
    },
  };
};

const sourceRequest = {
  context: {
    provider: 'github', instance: 'github.com', directory: '/repo', repositoryId: 'repo_one',
    accountId: 'account_one', bindingRevision: 2, primaryRemote: 'origin',
  },
  project: { id: 'acme/app', owner: 'acme', name: 'app' }, number: 42,
  expectedHeadSha: 'a'.repeat(40), requestedRemoteName: 'pr-alice',
};

const ENDPOINTS = [
  ['validate', '/api/git/worktrees/validate'],
  ['create', '/api/git/worktrees'],
  ['preview', '/api/git/worktrees/preview'],
];

const NON_OBJECT_BODIES = [
  ['an array', ['not', 'an', 'object']],
  ['a string', 'not-an-object'],
  ['a number', 42],
];

const WRONGLY_TYPED_BODIES = [
  ['branchName', { branchName: 42 }, 'branchName'],
  ['mode', { mode: 7 }, 'mode'],
  ['setUpstream', { setUpstream: 'yes' }, 'setUpstream'],
  ['changeRequestSource', { changeRequestSource: 'source' }, 'changeRequestSource'],
  ['startRef', { startRef: 42 }, 'startRef'],
];

const expectInvalidInputProblem = (response, path) => {
  expect(response.statusCode).toBe(400);
  expect(response.body.code).toBe('INVALID_REQUEST');
  expect(response.body.type).toBe('urn:ohpichamber:problem:INVALID_REQUEST');
  expect(response.body.status).toBe(400);
  if (path !== undefined) expect(response.body.details).toEqual({ path });
};

describe('worktree create trio body parsing', () => {
  beforeEach(() => {
    gitLibraries.validateWorktreeCreate.mockReset();
    gitLibraries.validateWorktreeCreate.mockResolvedValue({ ok: true, errors: [] });
    gitLibraries.previewWorktreeCreate.mockReset();
    gitLibraries.previewWorktreeCreate.mockResolvedValue({ directory: '/repo-wt', branchName: 'feature' });
    gitLibraries.createWorktree.mockReset();
    gitLibraries.createWorktree.mockResolvedValue({ path: '/repo-wt' });
    gitLibraries.markGeneratedBranchName.mockReset();
    gitLibraries.seedBranchTaskTitle.mockReset();
    gitLibraries.getRepositoryRemoteUrls.mockReset();
    gitLibraries.getRepositoryRemoteUrls.mockResolvedValue([]);
  });

  describe.each(ENDPOINTS)('POST %s', (_name, routePath) => {
    it.each(NON_OBJECT_BODIES)('answers %s body with a 400 problem and never reaches the service', async (_label, body) => {
      const { app, getRoute } = createRouteRegistry();
      registerGitRoutes(app);
      const response = createMockResponse();

      await getRoute('POST', routePath)({ query: { directory: '/repo' }, body }, response);

      expectInvalidInputProblem(response);
      expect(gitLibraries.validateWorktreeCreate).not.toHaveBeenCalled();
      expect(gitLibraries.previewWorktreeCreate).not.toHaveBeenCalled();
      expect(gitLibraries.createWorktree).not.toHaveBeenCalled();
    });

    it.each(WRONGLY_TYPED_BODIES)('answers a wrongly-typed %s field with the zod issue path', async (_label, body, path) => {
      const { app, getRoute } = createRouteRegistry();
      registerGitRoutes(app);
      const response = createMockResponse();

      await getRoute('POST', routePath)({ query: { directory: '/repo' }, body }, response);

      expectInvalidInputProblem(response, path);
      expect(gitLibraries.validateWorktreeCreate).not.toHaveBeenCalled();
      expect(gitLibraries.previewWorktreeCreate).not.toHaveBeenCalled();
      expect(gitLibraries.createWorktree).not.toHaveBeenCalled();
    });

    it('answers an absent body with a 400 problem and never reaches the service', async () => {
      const { app, getRoute } = createRouteRegistry();
      registerGitRoutes(app);
      const response = createMockResponse();

      await getRoute('POST', routePath)({ query: { directory: '/repo' } }, response);

      expectInvalidInputProblem(response);
      expect(gitLibraries.validateWorktreeCreate).not.toHaveBeenCalled();
      expect(gitLibraries.previewWorktreeCreate).not.toHaveBeenCalled();
      expect(gitLibraries.createWorktree).not.toHaveBeenCalled();
    });
  });

  it('passes a valid body to the validate service unchanged', async () => {
    const { app, getRoute } = createRouteRegistry();
    registerGitRoutes(app);
    const response = createMockResponse();
    const body = { mode: 'new', branchName: 'feature', startCommand: 'bun install', setUpstream: false };

    await getRoute('POST', '/api/git/worktrees/validate')({ query: { directory: '/repo' }, body }, response);

    expect(response.statusCode).toBe(200);
    expect(gitLibraries.validateWorktreeCreate).toHaveBeenCalledExactlyOnceWith('/repo',
      expect.objectContaining({ mode: 'new', branchName: 'feature', startCommand: 'bun install', setUpstream: false }),
      expect.anything());
  });

  it('passes a valid body to the preview service unchanged', async () => {
    const { app, getRoute } = createRouteRegistry();
    registerGitRoutes(app);
    const response = createMockResponse();
    const body = { mode: 'existing', worktreeName: 'wt-one', existingBranch: 'feature', startRef: 'abc123' };

    await getRoute('POST', '/api/git/worktrees/preview')({ query: { directory: '/repo' }, body }, response);

    expect(response.statusCode).toBe(200);
    expect(gitLibraries.previewWorktreeCreate).toHaveBeenCalledExactlyOnceWith('/repo',
      expect.objectContaining({ mode: 'existing', worktreeName: 'wt-one', existingBranch: 'feature', startRef: 'abc123' }));
  });

  it('passes a valid body to the create service unchanged', async () => {
    const { app, getRoute } = createRouteRegistry();
    registerGitRoutes(app, {
      networkOperations: { hydrateBoundCheckout: vi.fn(async () => ({ status: 'not-needed', submodules: [], lfs: [] })) },
      worktreeBootstrapStore: { read: vi.fn(), write: vi.fn() },
    });
    const response = createMockResponse();
    const body = { mode: 'new', branchName: 'feature', returnAfterDirectoryCreated: false };

    await getRoute('POST', '/api/git/worktrees')({ query: { directory: '/repo' }, body }, response);

    expect(response.statusCode).toBe(200);
    expect(gitLibraries.createWorktree).toHaveBeenCalledExactlyOnceWith('/repo',
      expect.objectContaining({ mode: 'new', branchName: 'feature' }),
      expect.anything());
  });

  it('accepts a valid changeRequestSource shape through the parse boundary', async () => {
    const resolvedSource = {
      context: sourceRequest.context,
      targetProject: sourceRequest.project,
      sourceProject: { id: 'alice/app', owner: 'alice', name: 'app' },
      number: 42, headRef: 'refs/heads/feature', headSha: 'a'.repeat(40),
      requestedRemoteName: 'pr-alice', endpoint: 'https://github.com/alice/app.git',
      classification: 'contributor-fork',
    };
    const transferContributorHead = vi.fn(async () => ({ state: 'succeeded' }));
    const { app, getRoute } = createRouteRegistry();
    registerGitRoutes(app, {
      resolveChangeRequestSource: vi.fn(async () => resolvedSource),
      resolveSourceControlAccount: vi.fn(async () => ({
        credentialId: resolvedSource.context.accountId, credentialRevision: 3,
        providerUserId: 'github.com#42', status: 'valid',
      })),
      createHttpsCredentialReference: vi.fn(() => 'credential_reference'),
      networkOperations: {
        transferContributorHead,
        hydrateBoundCheckout: vi.fn(async () => ({ status: 'not-needed', submodules: [], lfs: [] })),
      },
      contributorProvenance: { compareAndSwap: vi.fn() },
      worktreeBootstrapStore: { read: vi.fn(), write: vi.fn() },
    });
    const response = createMockResponse();
    const body = { mode: 'existing', worktreeName: 'pr-42', branchName: 'feature', changeRequestSource: sourceRequest };

    await getRoute('POST', '/api/git/worktrees')({ query: { directory: '/repo' }, body }, response);

    expect(response.statusCode).toBe(200);
    expect(gitLibraries.createWorktree).toHaveBeenCalled();
  });

  it('answers a changeRequestSource with wrongly-typed nested fields with the nested zod issue path', async () => {
    const { app, getRoute } = createRouteRegistry();
    registerGitRoutes(app);
    const response = createMockResponse();
    const body = {
      mode: 'existing', branchName: 'feature',
      changeRequestSource: { ...sourceRequest, number: 'forty-two' },
    };

    await getRoute('POST', '/api/git/worktrees')({ query: { directory: '/repo' }, body }, response);

    expectInvalidInputProblem(response, 'changeRequestSource.number');
    expect(gitLibraries.createWorktree).not.toHaveBeenCalled();
  });

  it('still rejects client-supplied contributor authority on a parsed valid-shaped body', async () => {
    const { app, getRoute } = createRouteRegistry();
    registerGitRoutes(app);
    const response = createMockResponse();

    await getRoute('POST', '/api/git/worktrees')({
      query: { directory: '/repo' },
      body: { contributorFork: true, ensureRemoteUrl: 'https://attacker.example/repository.git' },
    }, response);

    expect(response.statusCode).toBe(400);
    expect(response.body.details).toEqual({ reason: 'INVALID_CONTRIBUTOR_WORKTREE' });
    expect(gitLibraries.createWorktree).not.toHaveBeenCalled();
  });
});
