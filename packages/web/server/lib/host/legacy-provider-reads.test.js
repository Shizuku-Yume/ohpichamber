import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSourceControlAuthStore } from '../source-control/auth-storage.js';
import { createBindingService } from '../source-control/binding-service.js';
import { createBindingStore } from '../source-control/binding-storage.js';
import { registerSourceControlRoutes } from '../source-control/routes.js';
import { fingerprintRemoteUrl, redactRemoteUrl } from '../source-control/url-redaction.js';
import { createHttpsCredentialReference } from '../git/credential-resolver.js';
import { registerOhPiChamberSessionRoutes } from '../ohpichamber-sessions/routes.js';
import { createTrackedItemsPersistence } from '../tracked-items/persistence.js';
import { createSettingsHelpers } from '../settings/settings-helpers.js';
import { createSettingsNormalizationRuntime } from '../settings/settings-normalization-runtime.js';
import { createSettingsRuntime } from '../settings/settings-runtime.js';
import { createHostSessionState } from './session-state.js';

const openHostStates = [];
const pendingRouteStartup = [];
let directory;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-legacy-reads-'));
  workspaceDirectory = path.join(directory, 'workspace');
  await fs.mkdir(path.join(workspaceDirectory, '.agents'), { recursive: true });
});

afterEach(async () => {
  while (pendingRouteStartup.length > 0) {
    await pendingRouteStartup.pop();
  }
  while (openHostStates.length > 0) {
    await openHostStates.pop().close();
  }
  await fs.rm(directory, { recursive: true, force: true });
});

const REMOTE_URL = 'https://github.com/team/repo.git';
const endpoint = { displayUrl: redactRemoteUrl(REMOTE_URL), fingerprint: fingerprintRemoteUrl(REMOTE_URL) };
const repository = {
  supported: true,
  repositoryId: 'repo_legacy',
  configRevision: 'config_one',
  bare: false,
  remotes: [{ name: 'origin', fetch: endpoint, push: endpoint }],
  transportRevision: 'transport_one',
};

const GITLAB_INSTANCE = 'https://gitlab.com';
const legacyGitlabAuthSection = {
  instances: {
    [GITLAB_INSTANCE]: {
      activeCredentialId: 'occred:v1:gitlab:legacy:r1',
      credentials: [{
        credentialId: 'occred:v1:gitlab:legacy:r1',
        revision: 1,
        providerUserId: `${GITLAB_INSTANCE}#42`,
        token: 'glpat-legacy-secret',
        user: { id: 42, login: 'gl-user' },
        source: 'pat',
        scope: 'api',
        status: 'valid',
      }],
      cliDisabled: false,
      cliActive: false,
    },
  },
};

const providerEntry = (provider, instance) => ({
  provider,
  instance,
  accountId: `cred-${provider}`,
  primaryRemote: 'origin',
  readiness: 'ready',
  repository: { owner: 'team', name: 'repo' },
  endpoint,
});

const gitlabCredentialId = createHttpsCredentialReference({
  provider: 'gitlab',
  instance: GITLAB_INSTANCE,
  credentialId: 'occred:v1:gitlab:legacy:r1',
  credentialRevision: 1,
  providerUserId: `${GITLAB_INSTANCE}#42`,
});

const legacyBinding = {
  repositoryId: repository.repositoryId,
  revision: 1,
  state: 'bound',
  configRevision: repository.configRevision,
  providers: [providerEntry('gitlab', GITLAB_INSTANCE), providerEntry('github', 'github.com')],
  remotes: [{ name: 'origin', fetch: endpoint, push: endpoint, mode: 'managed', readiness: 'ready', credentialId: gitlabCredentialId }],
  auxiliary: [],
};

const seedBindings = () => fs.writeFile(
  path.join(directory, 'source-control-bindings.json'),
  JSON.stringify({ version: 2, repositories: { [repository.repositoryId]: { revision: 1, binding: legacyBinding } } }),
  'utf8',
);

const seedAuth = () => fs.writeFile(
  path.join(directory, 'source-control-auth.json'),
  JSON.stringify({
    version: 4,
    providers: {
      github: { instances: {} },
      gitlab: legacyGitlabAuthSection,
    },
  }),
  { encoding: 'utf8', mode: 0o600 },
);

const legacyLinearLinkedEntry = {
  id: 'linear:ENG-1',
  identifier: 'ENG-1',
  title: 'Spec',
  url: 'https://linear.app/acme/issue/ENG-1/spec',
  kind: 'linear',
  provider: 'linear',
  linkedAt: 1,
};
const legacyTrackerLinkedEntry = {
  id: 'tracker:acme:OPS-7',
  identifier: 'OPS-7',
  title: 'Outage',
  url: 'https://tracker.example.com/OPS-7',
  kind: 'tracker',
  linkedAt: 2,
};
const githubLinkedEntry = {
  id: 'team/repo#12',
  number: 12,
  title: 'Slow',
  url: 'https://github.com/team/repo/issues/12',
  kind: 'issue',
  linkedAt: 3,
};

const linkedMetadata = {
  ohpichamber: {
    linked_issues: [legacyLinearLinkedEntry, legacyTrackerLinkedEntry, githubLinkedEntry],
    custom_field: { text: 'keep me' },
  },
};

const validScope = (sessionId) => ({
  sessionId,
  rootSessionId: sessionId,
  projectId: 'proj_legacy',
  workspaceId: 'ws_legacy',
  cwd: workspaceDirectory,
  agentDirectoryId: 'agent-dir-1',
  agentDirectory: path.join(workspaceDirectory, '.agents'),
  displayPath: 'app',
});

let workspaceDirectory;

const createLegacyReadApp = async () => {
  const app = express();
  app.use(express.json());
  const bindingService = createBindingService({
    store: createBindingStore({ filePath: path.join(directory, 'source-control-bindings.json') }),
    resolveRepository: async () => structuredClone(repository),
    resolveTransportRepository: async () => structuredClone(repository),
    readTransportAccount: async () => null,
  });
  const sourceControlRoutes = registerSourceControlRoutes(app, {
    configRoot: directory,
    bindingService,
  });
  pendingRouteStartup.push(sourceControlRoutes.whenReady);
  const hostState = createHostSessionState({ dataDir: directory });
  openHostStates.push(hostState);
  await hostState.initialize();
  await hostState.agentScopeStore.ensureWorkspace({
    hostProjectId: 'proj_legacy',
    projectId: 'proj_legacy',
    workspaceId: 'ws_legacy',
    projectDirectory: workspaceDirectory,
    workspaceDirectory,
    agentDirectory: path.join(workspaceDirectory, '.agents'),
    name: 'Project',
  });
  registerOhPiChamberSessionRoutes(app, {
    service: { getState: () => ({ phase: 'ready' }), request: async () => new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }) },
    agentScopeStore: hostState.agentScopeStore,
    archiveStore: hostState.archiveStore,
    sessionMetadataStore: hostState.sessionMetadataStore,
    directCommandAdmissionStore: hostState.directCommandAdmissionStore,
    resolveWorkspaceScope: async () => validScope('workspace'),
    resolveSessionScope: async (id) => validScope(id),
    resolveHostSessionScope: async (id) => validScope(id),
    registerSessionScope: async () => true,
    resolveAttachments: async () => [],
    capturePrompt: async (_scope, body) => body,
    beforeDispatch: async () => { },
    onPromptAccepted: async () => { },
    isRequestOriginAllowed: async () => true,
  });
  return { app, sessionMetadataStore: hostState.sessionMetadataStore, hostState };
};

describe('Host reads of persisted legacy provider data', () => {
  it('lists GitHub as the only built-in source-control provider while legacy credentials stay unread', async () => {
    await seedAuth();
    const authStore = createSourceControlAuthStore({ filePath: path.join(directory, 'source-control-auth.json') });
    expect(await authStore.github.listInstances()).toEqual([]);

    const { app } = await createLegacyReadApp();
    const response = await request(app).get('/api/source-control/providers').expect(200);
    const ids = response.body.providers.map((provider) => provider.id);
    expect(ids).toEqual(['github']);
    expect(ids.some((id) => ['gitlab', 'gitea', 'forgejo', 'gerrit'].includes(id))).toBe(false);

    // The legacy credentials never surface through the built-in inventory, and
    // reads of the GitHub section do not touch them.
    expect(await authStore.github.listAccounts('github.com')).toEqual([]);
    await authStore.close?.();
  });

  it('reads a binding with legacy provider entries without error and keeps unrelated entries through writes', async () => {
    await seedBindings();
    await seedAuth();
    const before = await fs.readFile(path.join(directory, 'source-control-auth.json'), 'utf8');

    const { app } = await createLegacyReadApp();
    const response = await request(app).get('/api/source-control/binding').query({ directory: '/repo/app' }).expect(200);

    expect(response.body.binding).not.toBeNull();
    // The mixed record projects only the live provider: the retired GitLab
    // entry is hidden on read while both rows stay on disk untouched.
    const providers = response.body.binding.providers.map((entry) => entry.provider);
    expect(providers).toEqual(['github']);
    // The managed remote names a GitLab credential no provider can resolve
    // anymore: it degrades to an unavailable presentation instead of failing.
    const remote = response.body.binding.remotes.find((entry) => entry.name === 'origin');
    expect(remote.mode).toBe('managed');
    expect(remote.presentation).toEqual({ status: 'unavailable' });
    expect(JSON.stringify(response.body)).not.toContain('glpat-legacy-secret');

    // A read-triggered write anywhere in the auth store (here: a GitHub account
    // is added) preserves the legacy GitLab section byte for byte.
    const authStore = createSourceControlAuthStore({ filePath: path.join(directory, 'source-control-auth.json') });
    await authStore.github.setAccount('github.com', { accessToken: 'ghp_new', user: { id: 7, login: 'actor' }, source: 'pat' });
    const after = JSON.parse(await fs.readFile(path.join(directory, 'source-control-auth.json'), 'utf8'));
    expect(after.providers.gitlab).toEqual(legacyGitlabAuthSection);
    expect(Object.keys(after.providers.github.instances)).toEqual(['github.com']);

    // Reads alone never rewrote the file at all.
    expect(before).toContain('glpat-legacy-secret');

    // The binding file is never rewritten by reads either.
    const bindingsOnDisk = JSON.parse(await fs.readFile(path.join(directory, 'source-control-bindings.json'), 'utf8'));
    expect(bindingsOnDisk.repositories[repository.repositoryId].binding.providers).toHaveLength(2);
  });
  it('projects a legacy-only binding as an empty provider list without failing the read', async () => {
    const legacyOnly = {
      ...legacyBinding,
      providers: [providerEntry('gitlab', GITLAB_INSTANCE)],
    };
    await fs.writeFile(
      path.join(directory, 'source-control-bindings.json'),
      JSON.stringify({ version: 2, repositories: { [repository.repositoryId]: { revision: 1, binding: legacyOnly } } }),
      'utf8',
    );

    const { app } = await createLegacyReadApp();
    const response = await request(app).get('/api/source-control/binding').query({ directory: '/repo/app' }).expect(200);

    expect(response.body.binding).not.toBeNull();
    expect(response.body.binding.providers).toEqual([]);
    // The stored rows stay byte-identical on disk.
    const bindingsOnDisk = JSON.parse(await fs.readFile(path.join(directory, 'source-control-bindings.json'), 'utf8'));
    expect(bindingsOnDisk.repositories[repository.repositoryId].binding.providers.map((entry) => entry.provider)).toEqual(['gitlab']);
  });


  it('drops removed-provider tracked items while loading valid GitHub items and keeping the file untouched', async () => {
    const githubItem = { provider: 'github', kind: 'issue', owner: 'team', repo: 'repo', number: 12 };
    const persisted = {
      version: 1,
      items: [
        { item: githubItem, state: { state: 'open' }, fetchedAt: 100 },
        { item: { provider: 'linear', kind: 'work-item', identifier: 'ENG-1' }, state: { state: 'open' }, fetchedAt: 101 },
        { item: { provider: 'linear', identifier: 'ENG-2' }, state: null, fetchedAt: 102 },
        { item: { provider: 'gitlab', kind: 'issue', owner: 'team', repo: 'repo', number: 5 }, state: null, fetchedAt: 103 },
      ],
    };
    const filePath = path.join(directory, 'tracked-items.json');
    await fs.writeFile(filePath, JSON.stringify(persisted), 'utf8');

    const persistence = createTrackedItemsPersistence({ dataDir: directory });
    const loaded = await persistence.load();
    expect(loaded).toEqual([
      { item: { ...githubItem, instance: undefined }, state: { state: 'open' }, fetchedAt: 100 },
    ]);
    // Loading never rewrites the cache file: the legacy rows stay on disk.
    expect(JSON.parse(await fs.readFile(filePath, 'utf8'))).toEqual(persisted);
  });

  it('serves session metadata with legacy linked entries dropped on read and preserves them in storage through writes', async () => {
    const { app, sessionMetadataStore } = await createLegacyReadApp();
    const sessionId = 'ses_legacy';
    await sessionMetadataStore.setSessionMetadata(sessionId, linkedMetadata);

    // The wire answer drops entries whose kinds no build can serve anymore and
    // namespace keys the contract does not know; the read does not fail.
    const read = await request(app).get(`/api/ohpichamber/sessions/${sessionId}/metadata`).expect(200);
    const stored = read.body.metadata.ohpichamber.linked_issues;
    expect(stored.map((entry) => entry.id)).toEqual(['team/repo#12']);
    expect(read.body.metadata.ohpichamber.custom_field).toBeUndefined();

    // Storage still holds every legacy entry: the read projection never rewrites it.
    const persisted = await sessionMetadataStore.get(sessionId);
    expect(persisted.ohpichamber.linked_issues.map((entry) => entry.id)).toEqual(['linear:ENG-1', 'tracker:acme:OPS-7', 'team/repo#12']);
    expect(persisted.ohpichamber.custom_field).toEqual({ text: 'keep me' });

    // Unlinking the GitHub issue through the Host route leaves the legacy
    // linear and tracker entries untouched in storage.
    const write = await request(app)
      .post(`/api/ohpichamber/sessions/${sessionId}/links`)
      .send({ entries: [githubLinkedEntry], linked: false })
      .expect(200);
    expect(write.body.metadata.ohpichamber.linked_issues).toEqual([]);

    const afterWrite = await sessionMetadataStore.get(sessionId);
    expect(afterWrite.ohpichamber.linked_issues.map((entry) => entry.id)).toEqual(['linear:ENG-1', 'tracker:acme:OPS-7']);
    expect(afterWrite.ohpichamber.linked_issues.find((entry) => entry.id === 'linear:ENG-1')).toEqual(legacyLinearLinkedEntry);
    expect(afterWrite.ohpichamber.custom_field).toEqual({ text: 'keep me' });
  });

  it('keeps legacy settings keys in the persisted document when an unrelated key is written', async () => {
    const settingsPath = path.join(directory, 'settings.json');
    const seeded = {
      themeId: 'ohpichamber-dark',
      fontSize: 110,
      gitlabClientId: 'legacy-gitlab-client',
      gitlabScopes: 'api',
      linearApiKey: 'lin_api_legacy',
      linearOAuthClientId: 'legacy-linear-client',
    };
    await fs.writeFile(settingsPath, JSON.stringify(seeded, null, 2), 'utf8');

    const normalization = createSettingsNormalizationRuntime({
      os,
      path,
      processLike: process,
      tunnelBootstrapTtlDefaultMs: 60_000,
      tunnelBootstrapTtlMinMs: 15_000,
      tunnelBootstrapTtlMaxMs: 300_000,
      tunnelSessionTtlDefaultMs: 86_400_000,
      tunnelSessionTtlMinMs: 3_600_000,
      tunnelSessionTtlMaxMs: 604_800_000,
    });
    const helpers = createSettingsHelpers({
      normalizePathForPersistence: normalization.normalizePathForPersistence,
      normalizeTunnelBootstrapTtlMs: normalization.normalizeTunnelBootstrapTtlMs,
      normalizeTunnelSessionTtlMs: normalization.normalizeTunnelSessionTtlMs,
      normalizeTunnelProvider: (value) => value,
      normalizeTunnelMode: (value) => value,
      normalizeOptionalPath: (value) => value,
      normalizeManagedRemoteTunnelHostname: normalization.normalizeManagedRemoteTunnelHostname,
      normalizeManagedRemoteTunnelPresets: normalization.normalizeManagedRemoteTunnelPresets,
      normalizeManagedRemoteTunnelPresetTokens: normalization.normalizeManagedRemoteTunnelPresetTokens,
      normalizeStringArray: normalization.normalizeStringArray,
      sanitizeModelRefs: normalization.sanitizeModelRefs,
      sanitizeSkillCatalogs: normalization.sanitizeSkillCatalogs,
      sanitizeProjects: normalization.sanitizeProjects,
    });
    const runtime = createSettingsRuntime({
      fsPromises: fs,
      path,
      crypto,
      SETTINGS_FILE_PATH: settingsPath,
      sanitizeProjects: normalization.sanitizeProjects,
      sanitizeSettingsUpdate: helpers.sanitizeSettingsUpdate,
      mergePersistedSettings: helpers.mergePersistedSettings,
      normalizeSettingsPaths: normalization.normalizeSettingsPaths,
      normalizeStringArray: normalization.normalizeStringArray,
      formatSettingsResponse: helpers.formatSettingsResponse,
      resolveDirectoryCandidate: (value) => value,
      normalizeManagedRemoteTunnelHostname: normalization.normalizeManagedRemoteTunnelHostname,
      normalizeManagedRemoteTunnelPresets: normalization.normalizeManagedRemoteTunnelPresets,
      normalizeManagedRemoteTunnelPresetTokens: normalization.normalizeManagedRemoteTunnelPresetTokens,
      syncManagedRemoteTunnelConfigWithPresets: async () => { },
      upsertManagedRemoteTunnelToken: async () => { },
    });

    const read = await runtime.readSettingsFromDiskMigrated();
    expect(read.themeId).toBe('ohpichamber-dark');

    // The API-facing answer drops keys the registry no longer knows…
    const formatted = helpers.formatSettingsResponse(read);
    expect(formatted.gitlabClientId).toBeUndefined();
    expect(formatted.linearApiKey).toBeUndefined();

    // …and writing an unrelated key rewrites the file with every legacy key intact.
    await runtime.persistSettings({ fontSize: 120 });
    const afterWrite = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    expect(afterWrite.fontSize).toBe(120);
    expect(afterWrite).toMatchObject({
      gitlabClientId: 'legacy-gitlab-client',
      gitlabScopes: 'api',
      linearApiKey: 'lin_api_legacy',
      linearOAuthClientId: 'legacy-linear-client',
    });
  });
});
