import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createHostSessionState } from './session-state.js';
import { createHostAgentScopeRuntime, probeRepositoryPrimaryRoot, resolveDefaultAgentDirectory } from './agent-scope-runtime.js';
import { createSettingsNormalizationRuntime } from '../settings/settings-normalization-runtime.js';
import { createProjectDirectoryRuntime } from '../projects/project-directory-runtime.js';
import { getWorktrees } from '../git/service.js';
import { registerCanonicalHostRoutes } from './canonical-routes.js';
import { registerWalkthroughRoutes } from '../walkthrough/routes.js';
import { SessionReferences } from '../../../../agent-service/src/sessions/references.ts';

const fixtures = [];
const normalization = createSettingsNormalizationRuntime({
  os, path, processLike: process,
  canonicalPaths: {
    of: (value) => {
      try { return fs.realpathSync(value); } catch { return value; }
    },
    refresh: async () => {},
  },
});
const fixture = async ({ managedChats = false } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-scope-authority-'));
  const projectDirectory = path.join(root, 'project');
  const agentDirectory = path.join(root, 'agent');
  const settingsFile = path.join(root, 'settings.json');
  const managedChatsScope = managedChats ? { id: 'managed-chats', root: path.join(root, 'chats') } : undefined;
  fs.mkdirSync(projectDirectory);
  const saveProjects = (projects) => fs.writeFileSync(settingsFile, JSON.stringify({ projects }));
  saveProjects([{ id: 'host-project', path: projectDirectory, label: 'Project' }]);
  const owner = createHostSessionState({ dataDir: path.join(root, 'host') });
  fixtures.push({ root, owner });
  const directoryRuntime = createProjectDirectoryRuntime({
    fsPromises: fs.promises, path, normalizeDirectoryPath: normalization.normalizeDirectoryPath,
    sanitizeProjects: normalization.sanitizeProjects,
  });
  const runtime = createHostAgentScopeRuntime({
    store: owner.agentScopeStore,
    readSettings: async () => JSON.parse(await fs.promises.readFile(settingsFile, 'utf8')),
    sanitizeProjects: normalization.sanitizeProjects,
    validateDirectoryPath: directoryRuntime.validateDirectoryPath,
    getWorktrees, agentDirectory, managedChatsScope,
  });
  await runtime.initialize();
  return { root, projectDirectory, agentDirectory, settingsFile, owner, runtime, saveProjects, managedChatsScope };
};
afterEach(async () => {
  while (fixtures.length) {
    const { root, owner } = fixtures.pop();
    await owner.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
const admittedSession = (scope, sessionId = 'native-session') => ({
  sessionId, rootSessionId: sessionId, projectId: scope.projectId, workspaceId: scope.workspaceId,
  displayPath: scope.displayPath, createdAt: 1700000000000, updatedAt: 1700000000000,
  epoch: 'native-epoch', headSequence: '0', runtimeStatus: 'idle', activeRunId: null,
  mode: { kind: 'main' },
});

describe('configured Host scope authority', () => {
  it('selects the registered owner for a nested repository without admitting it or an outside path', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    const nested = path.join(projectDirectory, 'api');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(nested); fs.mkdirSync(outside);
    execFileSync('git', ['init', '-q', nested]);
    const owner = await runtime.resolveWorkspaceDirectory(projectDirectory);
    expect(await runtime.resolveWorkspaceDirectory(nested)).toBeNull();
    expect(await runtime.resolveRepositoryWorkspace(nested)).toEqual(owner);
    expect(await runtime.resolveRepositoryWorkspace(outside)).toBeNull();
    expect((await runtime.resolveWorkspaceScope(owner.workspaceId)).cwd).toBe(projectDirectory);
  });

  it('uses the owning workspace for nested bound PR walkthrough reads and generation', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    const nested = path.join(projectDirectory, 'api'); const outside = path.join(root, 'outside');
    fs.mkdirSync(nested); fs.mkdirSync(outside); execFileSync('git', ['init', '-q', nested]);
    const owner = await runtime.resolveWorkspaceDirectory(projectDirectory);
    const calls = []; const app = express(); app.use(express.json());
    const service = { getWalkthrough: async (args) => { calls.push(args); return { ok: true }; }, generateWalkthrough: async (args) => { calls.push(args); return { ok: true }; } };
    registerWalkthroughRoutes(app, { getWalkthroughService: async () => service, resolveWorkspaceDirectory: runtime.resolveWorkspaceDirectory, resolveRepositoryWorkspace: runtime.resolveRepositoryWorkspace, validateReadContext: async (context) => context });
    const source = { kind: 'pr', number: 2 }; const context = { repositoryId: 'repo', provider: 'github', instance: 'github.com', accountId: 'account', bindingRevision: 1, primaryRemote: 'origin' };
    const query = { directory: nested, source: JSON.stringify(source), ...context };
    expect((await request(app).get('/api/walkthrough').query(query)).status).toBe(200);
    expect((await request(app).post('/api/walkthrough/generate').send({ directory: nested, source, ...context })).status).toBe(200);
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).toMatchObject({ workspaceId: owner.workspaceId, directory: nested, readContext: { directory: nested } });
    expect((await request(app).get('/api/walkthrough').query({ ...query, directory: outside })).status).toBe(403);
    expect(calls).toHaveLength(2);
  });
  it('resolves SQLite-backed project, worktree and managed-chat directories through the canonical public projection', async () => {
    const { root, projectDirectory, agentDirectory, owner, runtime, managedChatsScope } = await fixture({ managedChats: true });
    execFileSync('git', ['init', '-q', projectDirectory]);
    execFileSync('git', ['-C', projectDirectory, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'scope fixture']);
    const worktreeDirectory = path.join(root, 'linked-worktree');
    execFileSync('git', ['-C', projectDirectory, 'worktree', 'add', '-q', '-b', 'scope-fixture', worktreeDirectory]);
    const chatDirectory = path.join(managedChatsScope.root, 'chat-one');
    fs.mkdirSync(chatDirectory);
    const app = express();
    registerCanonicalHostRoutes(app, {
      express,
      service: { getState: () => ({ phase: 'stopped' }), request: async () => { throw new Error('Directory resolution must remain Host-owned'); } },
      uiAuthController: { resolveAuthContext: async () => ({ type: 'client' }) },
      tunnelAuthController: { classifyRequestScope: () => 'local', getTunnelSessionFromRequest: () => null },
      isRequestOriginAllowed: () => true,
      resolveWorkspaceDirectory: runtime.resolveWorkspaceDirectory,
      resolveWorkspaceScope: runtime.resolveWorkspaceScope,
      resolveSessionScope: runtime.resolveSessionScope,
      resolveHostSessionScope: runtime.resolveSessionScope,
      listProjects: runtime.listProjects,
      listWorkspaces: runtime.listWorkspaces,
      resolveCredentialHandoff: async () => { throw new Error('Unexpected credential handoff'); },
      queueRoutes: (router) => router,
      sessionRoutes: (router) => router,
      attachmentRoutes: (router) => router,
    });
    for (const [directory, expectedDisplayPath, expectedName] of [
      [projectDirectory, '.', 'Project'],
      [worktreeDirectory, path.join('..', 'linked-worktree'), 'linked-worktree'],
      [chatDirectory, 'chat-one', 'chat-one'],
    ]) {
      const response = await request(app).post('/api/agent/v1/workspaces/resolve')
        .set('Authorization', 'Bearer fixture-client').send({ directory });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        workspaceId: expect.any(String), projectId: expect.any(String), name: expectedName, displayPath: expectedDisplayPath,
      });
      expect(response.text).not.toContain(root);
      const stored = await owner.agentScopeStore.getWorkspace(response.body.workspaceId);
      expect(stored).toMatchObject({ cwd: directory, agentDirectory, displayPath: null });
      await expect(runtime.resolveWorkspaceScope(response.body.workspaceId)).resolves.toMatchObject({
        cwd: directory, agentDirectory, displayPath: expectedDisplayPath,
      });
    }
  });

  it('keeps admitted chat identity across overlapping project promotion and Host restart through canonical aliases', async () => {
    const { root, projectDirectory, agentDirectory, owner, runtime, saveProjects, settingsFile, managedChatsScope } = await fixture({ managedChats: true });
    const physicalRoot = managedChatsScope.root;
    const configuredRoot = path.join(root, 'custom-chats-alias');
    fs.symlinkSync(physicalRoot, configuredRoot, 'dir');
    managedChatsScope.root = configuredRoot;
    const directory = path.join(physicalRoot, 'day', 'session-one');
    fs.mkdirSync(directory, { recursive: true });
    const alias = path.join(root, 'session-alias');
    fs.symlinkSync(directory, alias, 'dir');
    const canonical = await runtime.resolveWorkspaceDirectory(directory);
    const scope = await runtime.resolveWorkspaceScope(canonical.workspaceId);
    await runtime.registerSessionScope(admittedSession(scope, 'chat-session'));

    // Model settings promotion that already happened in an earlier Host process.
    saveProjects([
      { id: 'host-project', path: projectDirectory, label: 'Project' },
      { id: 'overlapping-project', path: alias, label: 'Explicit overlapping project' },
    ]);
    const overlap = await owner.agentScopeStore.ensureWorkspace({
      hostProjectId: 'overlapping-project', projectDirectory: directory,
      workspaceDirectory: directory, agentDirectory, name: 'Explicit overlapping project',
    });
    expect(overlap.workspaceId).not.toBe(canonical.workspaceId);
    for (const candidate of [directory, alias, path.join(configuredRoot, 'day', 'session-one')]) {
      await expect(runtime.resolveWorkspaceDirectory(candidate)).resolves.toEqual(canonical);
    }
    await expect(runtime.resolveWorkspaceDirectory(projectDirectory)).resolves.toMatchObject({ name: 'Project' });

    await owner.close();
    const reopened = createHostSessionState({ dataDir: path.join(root, 'host') });
    fixtures.find((entry) => entry.owner === owner).owner = reopened;
    const directoryRuntime = createProjectDirectoryRuntime({
      fsPromises: fs.promises, path, normalizeDirectoryPath: normalization.normalizeDirectoryPath,
      sanitizeProjects: normalization.sanitizeProjects,
    });
    const restarted = createHostAgentScopeRuntime({
      store: reopened.agentScopeStore,
      readSettings: async () => JSON.parse(await fs.promises.readFile(settingsFile, 'utf8')),
      sanitizeProjects: normalization.sanitizeProjects,
      validateDirectoryPath: directoryRuntime.validateDirectoryPath,
      getWorktrees, agentDirectory, managedChatsScope,
    });
    await restarted.initialize();
    for (const candidate of [directory, alias, path.join(configuredRoot, 'day', 'session-one')]) {
      await expect(restarted.resolveWorkspaceDirectory(candidate)).resolves.toEqual(canonical);
    }
    await expect(restarted.resolveSessionScope('chat-session')).resolves.toMatchObject({ workspaceId: canonical.workspaceId });
    // Canonical precedence changes resolution only, not explicit settings or durable rows.
    await expect(reopened.agentScopeStore.getWorkspace(overlap.workspaceId)).resolves.toMatchObject({ workspaceId: overlap.workspaceId });
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).projects).toHaveLength(2);

    const replacementRoot = path.join(root, 'replacement-chats');
    fs.mkdirSync(replacementRoot);
    fs.unlinkSync(configuredRoot);
    fs.symlinkSync(replacementRoot, configuredRoot, 'dir');
    await expect(restarted.resolveSessionScope('chat-session')).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
  });

  it('leaves a managed chat whose folder was deleted out of discovery instead of failing it', async () => {
    const { runtime, managedChatsScope } = await fixture({ managedChats: true });
    const removed = path.join(managedChatsScope.root, 'chat-removed');
    const kept = path.join(managedChatsScope.root, 'chat-kept');
    fs.mkdirSync(removed);
    fs.mkdirSync(kept);
    const removedScope = await runtime.resolveWorkspaceDirectory(removed);
    const keptScope = await runtime.resolveWorkspaceDirectory(kept);
    fs.rmSync(removed, { recursive: true });
    const listed = await runtime.listWorkspaces();
    expect(listed.errors).toEqual({});
    const ids = listed.items.map((item) => item.workspaceId);
    expect(ids).toContain(keptScope.workspaceId);
    expect(ids).not.toContain(removedScope.workspaceId);
  });

  it('does not fall through to an overlapping project when managed admission fails', async () => {
    const { projectDirectory, agentDirectory, runtime, saveProjects, managedChatsScope } = await fixture({ managedChats: true });
    const directory = path.join(managedChatsScope.root, 'chat-one');
    fs.mkdirSync(directory);
    saveProjects([{ id: 'overlapping-project', path: directory }]);
    let projectAdmissions = 0;
    const failing = createHostAgentScopeRuntime({
      store: {
        ensureWorkspace: async ({ hostProjectId }) => {
          if (hostProjectId === managedChatsScope.id) throw new Error('managed metadata unavailable');
          projectAdmissions += 1;
          throw new Error('Unexpected project admission');
        },
      },
      readSettings: async () => ({ projects: [{ id: 'overlapping-project', path: directory }] }),
      sanitizeProjects: normalization.sanitizeProjects,
      validateDirectoryPath: async (candidate) => ({ ok: true, directory: fs.realpathSync(candidate) }),
      getWorktrees: async () => [], agentDirectory, managedChatsScope,
    });
    await expect(failing.resolveWorkspaceDirectory(directory)).rejects.toThrow('managed metadata unavailable');
    expect(projectAdmissions).toBe(0);
    // The healthy owner still admits the same chat, and unrelated paths stay unconfigured.
    await expect(runtime.resolveWorkspaceDirectory(directory)).resolves.toMatchObject({ name: 'chat-one' });
    await expect(runtime.resolveWorkspaceDirectory(projectDirectory)).resolves.toBeNull();
  });

  it('revokes persisted workspace and session access when the configured project is removed', async () => {
    const { root, projectDirectory, agentDirectory, owner, runtime, saveProjects } = await fixture();
    const projects = await runtime.listProjects();
    const scope = await runtime.resolveWorkspaceScope(projects.items[0].workspaceIds[0]);
    await runtime.registerSessionScope(admittedSession(scope));
    const unconfigured = path.join(projectDirectory, 'ordinary-directory');
    fs.mkdirSync(unconfigured);
    const unrelated = await owner.agentScopeStore.ensureWorkspace({
      hostProjectId: 'host-project', projectDirectory, workspaceDirectory: unconfigured,
      agentDirectory, name: 'Project',
    });
    await expect(runtime.resolveWorkspaceScope(unrelated.workspaceId)).resolves.toBeNull();
    const publicWorkspaces = await runtime.listWorkspaces();
    expect(publicWorkspaces.items.map((item) => item.workspaceId)).toEqual([scope.workspaceId]);
    expect(JSON.stringify({ projects, publicWorkspaces })).not.toContain(root);
    saveProjects([]);
    await expect(runtime.resolveWorkspaceScope(scope.workspaceId)).resolves.toBeNull();
    await expect(runtime.resolveSessionScope('native-session')).resolves.toBeNull();
    await expect(runtime.listProjects()).resolves.toEqual({ items: [], errors: {} });
    // Revocation does not rewrite the captured identity or erase durable metadata.
    await expect(owner.agentScopeStore.getSession('native-session')).resolves.toMatchObject({
      workspaceId: scope.workspaceId, rootSessionId: 'native-session', cwd: projectDirectory,
    });
  });

  it('admits real registered Git worktrees and excludes them after removal', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    execFileSync('git', ['init', '-q', projectDirectory]);
    execFileSync('git', ['-C', projectDirectory, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'scope fixture']);
    const worktreeDirectory = path.join(root, 'linked-worktree');
    execFileSync('git', ['-C', projectDirectory, 'worktree', 'add', '-q', '-b', 'scope-fixture', worktreeDirectory]);
    const workspaces = await runtime.listWorkspaces();
    const linked = workspaces.items.find((item) => item.displayPath === path.join('..', 'linked-worktree'));
    expect(linked).toMatchObject({ name: 'linked-worktree' });
    const scope = await runtime.resolveWorkspaceScope(linked.workspaceId);
    expect(scope.cwd).toBe(worktreeDirectory);
    await expect(runtime.registerSessionScope({ ...admittedSession(scope), projectId: 'foreign-project' }))
      .rejects.toMatchObject({ code: 'METADATA_WRITE_FAILED' });
    await runtime.registerSessionScope(admittedSession(scope));
    execFileSync('git', ['-C', projectDirectory, 'worktree', 'remove', worktreeDirectory]);
    await expect(runtime.listWorkspaces()).resolves.toMatchObject({
      items: [expect.objectContaining({ displayPath: '.' })], errors: {},
    });
    await expect(runtime.resolveRelocationSourceScope('native-session')).resolves.toMatchObject({ workspaceId: scope.workspaceId, cwd: worktreeDirectory });
    await expect(runtime.resolveSessionScope('native-session')).rejects.toMatchObject({ code: 'METADATA_READ_FAILED' });
  });

  it('keeps archived sessions of a removed worktree listed and readable', async () => {
    const { root, projectDirectory, owner, runtime } = await fixture();
    execFileSync('git', ['init', '-q', projectDirectory]);
    execFileSync('git', ['-C', projectDirectory, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'scope fixture']);
    const worktreeDirectory = path.join(root, 'archived-worktree');
    execFileSync('git', ['-C', projectDirectory, 'worktree', 'add', '-q', '-b', 'archived-fixture', worktreeDirectory]);
    const linked = (await runtime.listWorkspaces()).items.find((item) => item.displayPath === path.join('..', 'archived-worktree'));
    const scope = await runtime.resolveWorkspaceScope(linked.workspaceId);
    await runtime.registerSessionScope(admittedSession(scope, 'archived-session'));
    await runtime.registerSessionScope(admittedSession(scope, 'open-session'));
    await owner.archiveStore.archive(['archived-session']);
    execFileSync('git', ['-C', projectDirectory, 'worktree', 'remove', worktreeDirectory]);
    expect((await runtime.listWorkspaces()).items.map((item) => item.workspaceId)).toContain(scope.workspaceId);
    await expect(runtime.resolveSessionScope('archived-session')).resolves.toMatchObject({ workspaceId: scope.workspaceId, cwd: worktreeDirectory, checkoutRemoved: true });
    await expect(runtime.resolveWorkspaceDirectory(worktreeDirectory)).resolves.toMatchObject({ workspaceId: scope.workspaceId });
    const app = express();
    registerCanonicalHostRoutes(app, {
      express, service: { getState: () => ({ phase: 'ready' }), request: async () => { throw new Error('Unexpected Agent Service request'); } },
      uiAuthController: { resolveAuthContext: async () => ({ type: 'client' }) },
      tunnelAuthController: { classifyRequestScope: () => 'local', getTunnelSessionFromRequest: () => null },
      isRequestOriginAllowed: () => true,
      resolveWorkspaceScope: runtime.resolveWorkspaceScope, resolveWorkspaceDirectory: runtime.resolveWorkspaceDirectory,
      resolveSessionScope: runtime.resolveSessionScope, resolveHostSessionScope: runtime.resolveSessionScope,
      listProjects: runtime.listProjects, listWorkspaces: runtime.listWorkspaces,
      resolveCredentialHandoff: async () => { throw new Error('Unexpected credential handoff'); },
      queueRoutes: (router) => router, sessionRoutes: (router) => router, attachmentRoutes: (router) => router,
    });
    if (process.platform === 'win32') {
      const clientDirectory = worktreeDirectory.replace(/\\/g, '/');
      for (const directory of [clientDirectory, clientDirectory.replace(/^[A-Z]:/i, (drive) => drive.toLowerCase()) + '/']) {
        expect(await request(app).post('/api/agent/v1/workspaces/resolve').send({ directory }))
          .toMatchObject({ status: 200, body: { workspaceId: scope.workspaceId } });
      }
    }
    expect(await request(app).get(`/api/agent/v1/workspaces/${scope.workspaceId}/providers`)).toMatchObject({ status: 409, body: { code: 'SESSION_READ_ONLY' } });
    fs.mkdirSync(worktreeDirectory);
    await expect(runtime.resolveSessionScope('archived-session')).resolves.toBeNull();
  });

  it('does not replace a failed settings read with authoritative empty discovery', async () => {
    const { runtime, settingsFile } = await fixture();
    const projects = await runtime.listProjects();
    fs.writeFileSync(settingsFile, '{');
    await expect(runtime.listProjects()).rejects.toBeInstanceOf(SyntaxError);
    await expect(runtime.resolveWorkspaceScope(projects.items[0].workspaceIds[0])).rejects.toBeInstanceOf(SyntaxError);
  });

  it('a retargeted configured alias cannot authorize the old captured root', async () => {
    const { root, projectDirectory, runtime, saveProjects } = await fixture();
    const alias = path.join(root, 'project-alias');
    const nextProject = path.join(root, 'next-project');
    fs.mkdirSync(nextProject);
    fs.symlinkSync(projectDirectory, alias, 'dir');
    saveProjects([{ id: 'host-project', path: alias, label: 'Project' }]);
    const original = await runtime.listProjects();
    fs.unlinkSync(alias);
    fs.symlinkSync(nextProject, alias, 'dir');
    await expect(runtime.resolveWorkspaceScope(original.items[0].workspaceIds[0])).resolves.toBeNull();
    const replacement = await runtime.listProjects();
    expect(replacement.items[0].projectId).not.toBe(original.items[0].projectId);
  });

  it('authorizes persisted root and child routes after restart and cleans child records with root deletion', async () => {
    const { root: fixtureRoot, projectDirectory, agentDirectory, owner, runtime } = await fixture();
    const projects = await runtime.listProjects();
    const scope = await runtime.resolveWorkspaceScope(projects.items[0].workspaceIds[0]);
    const root = admittedSession(scope, 'root-session');
    const child = { ...root, sessionId: 'child-session', rootSessionId: root.sessionId };
    await runtime.registerSessionScope(root);
    await runtime.registerSessionScope(child);

    const serviceState = path.join(fixtureRoot, 'service');
    const references = new SessionReferences(serviceState);
    await references.initialize();
    const childRecord = { subagentId: 'subagent-1', parentSessionId: root.sessionId, childSessionId: child.sessionId, role: 'worker', status: 'completed', rootSessionId: root.sessionId, workspaceId: scope.workspaceId, projectId: scope.projectId, sessionFile: path.join(agentDirectory, 'child.jsonl') };
    await references.putSubagent(childRecord);
    await references.close();
    const reopened = new SessionReferences(serviceState);
    await reopened.initialize();
    const persistedChild = reopened.listSubagents(root.sessionId)[0];

    const history = { sessionId: child.sessionId, branch: { branchId: 'branch-1', branchVersion: '1', leafMessageId: 'message-1' }, turns: [], messages: [], nextCursor: null };
    const service = {
      getState: () => ({ phase: 'ready' }),
      request: async (url) => url.includes('/subagents')
        ? new Response(JSON.stringify(reopened.listSubagents(root.sessionId).map((record) => ({ subagentId: record.subagentId, parentSessionId: record.parentSessionId, childSessionId: record.childSessionId, role: record.role, status: record.status }))), { status: 200, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify(history), { status: 200, headers: { 'content-type': 'application/json' } }),
    };
    const app = express();
    registerCanonicalHostRoutes(app, {
      express, service,
      uiAuthController: { resolveAuthContext: async () => ({ type: 'client' }) },
      tunnelAuthController: { classifyRequestScope: () => 'local', getTunnelSessionFromRequest: () => null },
      isRequestOriginAllowed: () => true,
      resolveWorkspaceScope: runtime.resolveWorkspaceScope, resolveWorkspaceDirectory: runtime.resolveWorkspaceDirectory,
      resolveSessionScope: runtime.resolveSessionScope, resolveHostSessionScope: runtime.resolveSessionScope,
      listProjects: runtime.listProjects, listWorkspaces: runtime.listWorkspaces,
      resolveCredentialHandoff: async () => { throw new Error('Unexpected credential handoff'); },
      queueRoutes: (router) => router, sessionRoutes: (router) => router, attachmentRoutes: (router) => router,
    });

    expect(await request(app).get('/api/agent/v1/subagents').query({ sessionId: root.sessionId })).toMatchObject({ status: 200, body: [{ childSessionId: child.sessionId }] });
    expect(await request(app).get(`/api/agent/v1/sessions/${child.sessionId}/history`)).toMatchObject({ status: 200, body: { sessionId: child.sessionId } });
    const foreignDirectory = path.join(projectDirectory, 'foreign');
    fs.mkdirSync(foreignDirectory);
    const foreign = await owner.agentScopeStore.ensureWorkspace({ hostProjectId: 'foreign-project', projectDirectory, workspaceDirectory: foreignDirectory, agentDirectory, name: 'Foreign' });
    await owner.agentScopeStore.bindSession({ sessionId: 'foreign-child', rootSessionId: 'foreign-child', workspaceId: foreign.workspaceId });
    expect((await request(app).get('/api/agent/v1/sessions/foreign-child/history')).status).toBe(403);

    await reopened.removeSubagents(root.sessionId);
    expect(reopened.listSubagents(root.sessionId)).toEqual([]);
    expect(await request(app).get('/api/agent/v1/subagents').query({ sessionId: root.sessionId })).toMatchObject({ status: 200, body: [] });
    await reopened.close();
  });

  it('discovers and retains archived worktree workspace when checkout directory is physically absent without requiring validateDirectory', async () => {
    const { projectDirectory, agentDirectory, owner, runtime } = await fixture();
    const worktreeDirectory = path.join(projectDirectory, 'worktree-to-delete');
    fs.mkdirSync(worktreeDirectory);
    const scope = await owner.agentScopeStore.ensureWorkspace({
      hostProjectId: 'host-project',
      projectDirectory,
      workspaceDirectory: worktreeDirectory,
      agentDirectory,
      name: 'Worktree',
    });
    await owner.agentScopeStore.bindSession({
      sessionId: 'ses_archived_wt',
      rootSessionId: 'ses_archived_wt',
      workspaceId: scope.workspaceId,
    });
    const key = { hostProjectId: 'host-project', archiveId: 'arc_deleted_wt' };
    let binding = await owner.agentScopeStore.createWorktreeArchive({
      ...key,
      archiveRef: 'refs/openchamber/archive/arc_deleted_wt',
      snapshotCommit: 'a'.repeat(40),
      anchorWorkspaceId: scope.workspaceId,
      claimId: 'claim_archived',
      claimGeneration: `host_${process.pid}_test`,
      branchName: 'feature-deleted',
      branchOid: null,
    });
    binding = await owner.agentScopeStore.archiveWorktreeSessions(key, 'claim_archived', 1700000000000);
    binding = await owner.agentScopeStore.setWorktreeArchivePhase(key, 'claim_archived', binding.revision, 'removal_pending');
    await owner.agentScopeStore.finishWorktreeArchive(key, 'claim_archived');
    expect(await owner.agentScopeStore.isWorktreeArchived(scope.workspaceId)).toBe(true);
    expect(await owner.agentScopeStore.listArchivedWorktreeWorkspaces()).toContain(scope.workspaceId);

    // Physically delete the checkout directory on disk
    fs.rmSync(worktreeDirectory, { recursive: true, force: true });
    expect(fs.existsSync(worktreeDirectory)).toBe(false);

    // listWorkspaces must discover and retain the archived workspace scope without calling validateDirectory on the deleted checkout
    const listed = await runtime.listWorkspaces();
    expect(listed.errors).toEqual({});
    const found = listed.items.find((item) => item.workspaceId === scope.workspaceId);
    expect(found).toBeDefined();
    expect(found?.workspaceId).toBe(scope.workspaceId);

    // resolveWorkspaceScope also authorizes and retains the archived workspace
    const resolved = await runtime.resolveWorkspaceScope(scope.workspaceId);
    expect(resolved).not.toBeNull();
    expect(resolved?.workspaceId).toBe(scope.workspaceId);
    expect(resolved?.cwd).toBe(worktreeDirectory);
  });

  it('admits a linked worktree of a repository nested inside the project as that project\'s workspace', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    const nestedRepo = path.join(projectDirectory, 'vendor', 'lib');
    fs.mkdirSync(nestedRepo, { recursive: true });
    execFileSync('git', ['init', '-q', nestedRepo]);
    execFileSync('git', ['-C', nestedRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'nested fixture']);
    const linked = path.join(root, 'lib-checkout');
    execFileSync('git', ['-C', nestedRepo, 'worktree', 'add', '-q', '-b', 'nested-feature', linked]);

    const workspace = await runtime.resolveWorkspaceDirectory(linked);
    expect(workspace).not.toBeNull();

    const scope = await runtime.resolveWorkspaceScope(workspace.workspaceId);
    expect(scope).not.toBeNull();
    expect(scope.cwd).toBe(fs.realpathSync(linked));
    const project = await runtime.resolveWorkspaceDirectory(projectDirectory);
    expect(scope.projectId).toBe(project.projectId);
    // The workspace belongs to the registered project root, but the linked
    // checkout never becomes a listed worktree of the project itself.
    expect(scope.projectDirectory).toBe(fs.realpathSync(projectDirectory));
  });

  it('keeps the repository probe on the real checkout when GIT_DIR and GIT_WORK_TREE poison the process environment', async () => {
    const { root, projectDirectory } = await fixture();
    const nestedRepo = path.join(projectDirectory, 'vendor', 'lib');
    fs.mkdirSync(nestedRepo, { recursive: true });
    execFileSync('git', ['init', '-q', nestedRepo]);
    const linked = path.join(root, 'lib-checkout');
    execFileSync('git', ['-C', nestedRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'nested fixture']);
    execFileSync('git', ['-C', nestedRepo, 'worktree', 'add', '-q', '-b', 'nested-feature', linked]);

    const clean = await probeRepositoryPrimaryRoot(linked);
    expect(clean).not.toBeNull();
    // A poisoned server environment must not relocate the probe's repository:
    // inherited GIT_DIR/GIT_WORK_TREE/GIT_COMMON_DIR win over `-C`, so the
    // probe passes git a scrubbed environment instead of the process one.
    const savedEnv = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE, GIT_COMMON_DIR: process.env.GIT_COMMON_DIR };
    process.env.GIT_DIR = path.join(root, 'nonexistent-git-dir');
    process.env.GIT_WORK_TREE = path.join(root, 'nonexistent-work-tree');
    process.env.GIT_COMMON_DIR = path.join(root, 'nonexistent-common-dir');
    try {
      expect(await probeRepositoryPrimaryRoot(linked)).toBe(clean);
    } finally {
      for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('rejects nested admission for prefix-sibling folders, the nested repo itself, plain nesting, and prunable checkouts', async () => {
    const { root, projectDirectory, runtime, saveProjects } = await fixture();
    // Path-prefix confusion: a repository inside `/a/app2` is not inside `/a/app`.
    const siblingBase = path.join(root, 'project-sibling');
    const siblingRepo = path.join(siblingBase, 'vendor', 'lib');
    fs.mkdirSync(siblingRepo, { recursive: true });
    execFileSync('git', ['init', '-q', siblingRepo]);
    execFileSync('git', ['-C', siblingRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'sibling fixture']);
    const siblingCheckout = path.join(root, 'sibling-checkout');
    execFileSync('git', ['-C', siblingRepo, 'worktree', 'add', '-q', '-b', 'sibling-feature', siblingCheckout]);
    expect(fs.realpathSync(siblingBase).startsWith(fs.realpathSync(projectDirectory))).toBe(true);
    expect(await runtime.resolveWorkspaceDirectory(siblingCheckout)).toBeNull();

    // The nested repository's own primary checkout is ordinary containment,
    // never a nested admission.
    const nestedRepo = path.join(projectDirectory, 'vendor', 'lib');
    fs.mkdirSync(nestedRepo, { recursive: true });
    execFileSync('git', ['init', '-q', nestedRepo]);
    execFileSync('git', ['-C', nestedRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'nested fixture']);
    expect(await runtime.resolveWorkspaceDirectory(nestedRepo)).toBeNull();

    // A directory merely contained in the project with no Git worktree link
    // to any nested repository admits nothing.
    const plain = path.join(root, 'plain-copy');
    fs.mkdirSync(plain);
    expect(await runtime.resolveWorkspaceDirectory(plain)).toBeNull();

    // A prunable (missing) linked checkout admits nothing: Git can no longer
    // confirm it.
    const linked = path.join(root, 'lib-checkout');
    execFileSync('git', ['-C', nestedRepo, 'worktree', 'add', '-q', '-b', 'nested-feature', linked]);
    fs.rmSync(linked, { recursive: true, force: true });
    expect(await runtime.resolveWorkspaceDirectory(linked)).toBeNull();

    // A separate clone of the same repository outside the project admits
    // nothing: containment of the primary root is what links the repository
    // to the project.
    const externalClone = path.join(root, 'external-clone');
    execFileSync('git', ['clone', '-q', nestedRepo, externalClone]);
    const externalCheckout = path.join(root, 'external-checkout');
    execFileSync('git', ['-C', externalClone, 'worktree', 'add', '-q', '-b', 'external-feature', externalCheckout]);
    expect(await runtime.resolveWorkspaceDirectory(externalCheckout)).toBeNull();
    saveProjects([{ id: 'host-project', path: projectDirectory, label: 'Project' }]);
  });

  it('drops the nested workspace admission once Git no longer lists the checkout', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    const nestedRepo = path.join(projectDirectory, 'vendor', 'lib');
    fs.mkdirSync(nestedRepo, { recursive: true });
    execFileSync('git', ['init', '-q', nestedRepo]);
    execFileSync('git', ['-C', nestedRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'nested fixture']);
    const linked = path.join(root, 'lib-checkout');
    execFileSync('git', ['-C', nestedRepo, 'worktree', 'add', '-q', '-b', 'nested-feature', linked]);

    const workspace = await runtime.resolveWorkspaceDirectory(linked);
    expect(workspace).not.toBeNull();
    expect(await runtime.resolveWorkspaceScope(workspace.workspaceId)).not.toBeNull();

    // Removing the worktree in Git ends the admission even while the
    // directory still exists on disk.
    execFileSync('git', ['-C', nestedRepo, 'worktree', 'remove', '--force', linked]);
    fs.mkdirSync(linked);
    expect(await runtime.resolveWorkspaceScope(workspace.workspaceId)).toBeNull();
  });

  it('resolveDefaultAgentDirectory honors OMP_PROFILE, PI_PROFILE, and PI_CONFIG_DIR with safe fallback', () => {
    const home = '/fake/home';
    expect(resolveDefaultAgentDirectory({}, home)).toBe(path.join(home, '.omp', 'agent'));
    expect(resolveDefaultAgentDirectory({ OMP_PROFILE: 'reviewer' }, home)).toBe(path.join(home, '.omp', 'profiles', 'reviewer', 'agent'));
    expect(resolveDefaultAgentDirectory({ PI_PROFILE: 'worker-1' }, home)).toBe(path.join(home, '.omp', 'profiles', 'worker-1', 'agent'));
    expect(resolveDefaultAgentDirectory({ OMP_PROFILE: '../unsafe/escape' }, home)).toBe(path.join(home, '.omp', 'agent'));
    expect(resolveDefaultAgentDirectory({ PI_CONFIG_DIR: '/custom/config/dir' }, home)).toBe(path.resolve('/custom/config/dir'));
  });
});

describe('nested checkout inventory', () => {
  it('lists an admitted linked nested checkout in the workspace inventory without making it a project worktree', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    const nestedRepo = path.join(projectDirectory, 'vendor', 'lib');
    fs.mkdirSync(nestedRepo, { recursive: true });
    execFileSync('git', ['init', '-q', nestedRepo]);
    execFileSync('git', ['-C', nestedRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'nested fixture']);
    const linked = path.join(root, 'lib-checkout');
    execFileSync('git', ['-C', nestedRepo, 'worktree', 'add', '-q', '-b', 'nested-feature', linked]);

    // Admission still works lazily through resolve (pre-existing behavior).
    const admitted = await runtime.resolveWorkspaceDirectory(linked);
    expect(admitted).not.toBeNull();

    // The regression: inventory must enumerate the admitted checkout. Before
    // the fix the unscoped listing never contained it, so the sidebar's
    // association layer had no session to see.
    const listed = await runtime.listWorkspaces();
    expect(listed.errors).toEqual({});
    const found = listed.items.find((item) => item.workspaceId === admitted.workspaceId);
    expect(found).toBeDefined();
    expect(found?.projectId).toBe(admitted.projectId);

    // The project root itself is listed once; the nested checkout is its own
    // workspace, not a manageable worktree of the project repository.
    const ids = listed.items.map((item) => item.workspaceId);
    expect(new Set(ids).size).toBe(ids.length);
    const projectRoot = listed.items.find((item) => item.displayPath === '.');
    expect(projectRoot).toBeDefined();
    expect(found?.workspaceId).not.toBe(projectRoot?.workspaceId);

    // A real session admitted in the nested checkout resolves under the project
    // through the unscoped inventory path, proving end-to-end visibility.
    const scope = await runtime.resolveWorkspaceScope(admitted.workspaceId);
    expect(scope).not.toBeNull();
    await runtime.registerSessionScope(admittedSession(scope, 'nested-session'));
    await expect(runtime.resolveSessionScope('nested-session')).resolves.toMatchObject({
      workspaceId: admitted.workspaceId,
      projectId: admitted.projectId,
    });
    const projects = await runtime.listProjects();
    const owner = projects.items.find((item) => item.projectId === admitted.projectId);
    expect(owner?.workspaceIds).toContain(admitted.workspaceId);
  });

  it('drops the nested checkout from inventory once Git stops listing it', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    const nestedRepo = path.join(projectDirectory, 'vendor', 'lib');
    fs.mkdirSync(nestedRepo, { recursive: true });
    execFileSync('git', ['init', '-q', nestedRepo]);
    execFileSync('git', ['-C', nestedRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'nested fixture']);
    const linked = path.join(root, 'lib-checkout');
    execFileSync('git', ['-C', nestedRepo, 'worktree', 'add', '-q', '-b', 'nested-feature', linked]);
    const admitted = await runtime.resolveWorkspaceDirectory(linked);
    expect((await runtime.listWorkspaces()).items.map((item) => item.workspaceId)).toContain(admitted.workspaceId);

    execFileSync('git', ['-C', nestedRepo, 'worktree', 'remove', '--force', linked]);
    const listed = await runtime.listWorkspaces();
    expect(listed.items.map((item) => item.workspaceId)).not.toContain(admitted.workspaceId);
  });

  it('does not enumerate a checkout of a clone outside the project or enumerate anything when no nested repository exists', async () => {
    const { root, projectDirectory, runtime } = await fixture();
    const before = await runtime.listWorkspaces();
    expect(before.errors).toEqual({});
    const externalRepo = path.join(root, 'external');
    fs.mkdirSync(externalRepo);
    execFileSync('git', ['init', '-q', externalRepo]);
    execFileSync('git', ['-C', externalRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'external']);
    const externalCheckout = path.join(root, 'external-checkout');
    execFileSync('git', ['-C', externalRepo, 'worktree', 'add', '-q', '-b', 'ext-feature', externalCheckout]);
    const listed = await runtime.listWorkspaces();
    expect(listed.errors).toEqual({});
    expect(listed.items).toHaveLength(before.items.length);
  });

  it('marks enumeration truncated when the directory budget is exhausted and does not cache it as complete', async () => {
    const { projectDirectory, runtime } = await fixture();
    // Build a tree deeper than the 2000-directory scan budget: 46x46 = 2116
    // leaf directories at depth 2, no nested repository anywhere.
    for (let outer = 0; outer < 46; outer += 1) {
      for (let inner = 0; inner < 46; inner += 1) {
        fs.mkdirSync(path.join(projectDirectory, `d${outer}`, `e${inner}`), { recursive: true });
      }
    }
    const truncated = await runtime.listWorkspaces();
    expect(truncated.errors['nested-scan-0']).toBe('METADATA_READ_FAILED');
    // The inventory error must not mark the healthy project workspace as failed.
    expect(Object.keys(truncated.errors)).toEqual(['nested-scan-0']);
  });

  it('records a keyed error when a nested repository worktree listing fails instead of falling silent', async () => {
    const { root, projectDirectory, agentDirectory, owner, settingsFile, saveProjects } = await fixture();
    const normalizationRuntime = createSettingsNormalizationRuntime({
      os, path, processLike: process, realpathSync: fs.realpathSync, readdirSync: fs.readdirSync,
    });
    const nestedRepo = path.join(projectDirectory, 'vendor', 'lib');
    fs.mkdirSync(nestedRepo, { recursive: true });
    execFileSync('git', ['init', '-q', nestedRepo]);
    execFileSync('git', ['-C', nestedRepo, '-c', 'user.name=Scope fixture', '-c', 'user.email=scope@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'nested fixture']);
    const directoryRuntime = createProjectDirectoryRuntime({
      fsPromises: fs.promises, path, normalizeDirectoryPath: normalization.sanitizeProjects ? normalization.normalizeDirectoryPath : undefined,
      sanitizeProjects: normalization.sanitizeProjects,
    });
    const failing = createHostAgentScopeRuntime({
      store: owner.agentScopeStore,
      readSettings: async () => JSON.parse(await fs.promises.readFile(settingsFile, 'utf8')),
      sanitizeProjects: normalization.sanitizeProjects,
      validateDirectoryPath: directoryRuntime.validateDirectoryPath,
      getWorktrees: async (directory) => {
        if (fs.realpathSync(directory) === fs.realpathSync(nestedRepo)) throw new Error('git worktree list exploded');
        return getWorktrees(directory);
      },
      agentDirectory,
    });
    await failing.initialize();
    const listed = await failing.listWorkspaces();
    expect(Object.keys(listed.errors).some((key) => key.startsWith('nested-worktrees-'))).toBe(true);
  });

});
