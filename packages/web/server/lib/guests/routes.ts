import express from 'express';
import { guestStorageRequestSchema } from 'ohpichamber-sdk/schemas';
import { runGuestStorage } from './storage.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import { z } from 'zod';
import type { Application, Request, Response, QueryValue } from '../shared/http-contracts.js';
import { problem, problemCodeForStatus } from '../shared/http-problem.js';
import type { InstalledGuest } from './catalog.js';
import type { GuestRecord, JsonValue } from './contracts.js';
import type { TrackerRegistry } from '../trackers/tracker-contract.js';
import { hasErrorCode, hasErrorMessage, hasErrorName, hasStatusCode, isRecord, isString } from '../shared/guards.js';

import {
  GUEST_CAPABILITIES,
  GUEST_GENERATE_OUTPUT_TOKENS_MAX,
  GUEST_GENERATE_PROMPT_MAX,
  GUEST_GENERATE_SYSTEM_MAX,
  GUEST_GENERATE_TEXT_MAX,
  GUEST_FILE_CONTENT_MAX,
  GUEST_FILE_PATH_MAX,
  guestFramePolicy,
  guestToolLinkSettingIds,
  isGuestRequestPath,
  requestedGuestCapabilities,
  resolveIntegrationAuth,
} from 'ohpichamber-sdk';

import {
  findInstalledGuest,
  hasGuestFrame,
  inspectGuestPackage,
  invalidateGuestCatalog,
  isGuestPanelId,
  lastLoadedGuestAt,
  listInstalledGuests,
  noteGuestPackageChanged,
  resolveGuestServedFile,
  toPublicGuest,
} from './catalog.js';
import { readInstallFolders, readUploadFolders, registerGuestAvailabilityRoutes } from './availability-routes.js';
import { guestMarks, mayGuestShowMarks } from './marks.js';
import { createGuestPackageWatch } from './package-watch.js';
import { runGuestFileOperation } from './files.js';
import { createGuestFrameGrants } from './frame-grants.js';
import { injectGuestAssetTokens, parseGuestUrlToken } from './html-tokens.js';
import { injectGuestDocumentStyles } from './html-styles.js';
import { injectSvgRootColor } from '../appearance/project-icon-routes.js';

const SVG_THEME_COLORS = new Map([['light', '#111111'], ['dark', '#f5f5f5']]);
import { installGuest, installGuestFromZipBuffer, parseInstallRequest, uninstallGuest } from './install.js';
import { guestUploadMaxBytes, readGuestUploadBody } from './upload.js';
import { checkAllGuestUpdates, updateGuest, withGuestUpdate } from './updates.js';
import { extensionsPersistPath, readExtensionStore, setCapabilityGrants } from './persist.js';
import { guestGrantScope, sameCredentialTarget } from './grant-scope.js';
import { dropGuestTokens, forgetGuestAuth, getGuestAuth, guestAuthPersistPath, patchGuestAuth, readGuestAuthStore } from './auth-store.js';
import {
  disconnectHostGuest,
  startHostGuestAuthorization,
  toGuestAuthResponse,
} from './host-session.js';
import {
  GuestOAuthError,
  consumeGuestAuthorization,
  disconnectGuestAuth,
  saveGuestOAuthClient,
  guestRedirectUri,
  saveGuestAccessToken,
  startGuestAuthorization,
  takeUsableGuestAuth,
  toPublicGuestAuth,
  toolLinkSettingsOf,
} from './oauth.js';
import { isMentionGuest, resolveGuestMention, searchGuestMentions } from './mentions.js';
import { proxyGuestRequest } from './request.js';
import {
  GuestServiceError,
  getServiceFailure,
  getServiceStatus,
  proxyGuestServiceRequest,
  setServiceSocketOverride,
  stopGuestService,
} from './service.js';
import { buildQuotaProvidersChangedEvent } from '../quota/extension-registry.js';



const json16 = express.json({ limit: '16kb' });
const json80 = express.json({ limit: '80kb' });
const jsonFiles = express.json({ limit: '12mb' });
const jsonGenerate = express.json({ limit: '512kb' });

const clientBodySchema = z.object({
  clientId: z.string().trim().min(1).max(400),
  clientSecret: z.string().trim().min(1).max(400).optional(),
});

const tokenBodySchema = z.object({
  token: z.string().trim().min(1).max(800),
  username: z.string().trim().max(200).optional(),
});

const capabilityGrantSchema = z.object({
  granted: z.array(z.enum(GUEST_CAPABILITIES)).max(GUEST_CAPABILITIES.length),
});

const requestBodySchema = z.object({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string().trim().min(1).refine(isGuestRequestPath),
  query: z.record(z.string().min(1).max(128), z.string().max(2000)).optional(),
  body: z.string().max(64_000).optional(),
});

const serviceRequestBodySchema = requestBodySchema.extend({
  viewerId: z.string().min(1).max(128).optional(),
});

const fileBodySchema = z.object({
  op: z.enum(['read', 'write', 'list', 'stat']),
  path: z.string().min(1).max(GUEST_FILE_PATH_MAX),
  content: z.string().max(GUEST_FILE_CONTENT_MAX).optional(),
}).refine((value) => value.op !== 'write' || value.content !== undefined, { path: ['content'] });

const generateBodySchema = z.object({
  workspaceId: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(GUEST_GENERATE_PROMPT_MAX),
  system: z.string().trim().min(1).max(GUEST_GENERATE_SYSTEM_MAX).optional(),
  maxOutputTokens: z.number().int().min(1).max(GUEST_GENERATE_OUTPUT_TOKENS_MAX).optional(),
});

const providerHeaderSchema = z.string().trim().min(1).max(200);

const guestHostSchema = z.string().regex(/^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/);

const socketOverrideBodySchema = z.object({
  id: z.string().trim().regex(/^[a-z][a-z0-9-]*$/).max(64),
  path: z.union([
    z.string().trim().min(1).max(512).refine((value) => !value.includes('\0')),
    z.literal(''),
    z.null(),
  ]).optional(),
});

const updateCheckBodySchema = z.object({
  force: z.boolean().optional(),
});

const queryValue = (req: Request, key: string) => {
  const raw = req.query?.[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return isString(value) ? value.trim() : '';
};

export const requestOrigin = (req: Pick<Request, 'headers' | 'secure'>) => {
  const forwarded = req.headers['x-forwarded-proto'];
  const proto = isString(forwarded) && forwarded.split(',')[0]
    ? forwarded.split(',')[0]?.trim()
    : req.secure
      ? 'https'
      : 'http';
  const hostHeader = req.headers['x-forwarded-host'] || req.headers.host;
  const host = isString(hostHeader) ? hostHeader.split(',')[0]?.trim() : '';
  if (!host) {
    return null;
  }
  return `${proto}://${host}`;
};

const escapeHtml = <Value>(value: Value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

export const renderOauthCallbackPage = <Message>({ title, message }: { title: string; message: Message }) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — OhPiChamber</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
         background: Canvas; color: CanvasText; }
  main { max-width: 34rem; padding: 2.5rem 2rem; text-align: center; }
  h1 { font-size: 1.25rem; margin: 0 0 0.75rem; }
  p { margin: 0; line-height: 1.5; opacity: 0.85; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(message)}</p>
</main>
</body>
</html>`;

type GuestInstallOutcome<Guest> =
  | { ok: true; guest: Guest; replaced: boolean }
  | { ok: false; code: string; id?: string; reason?: string; required?: string };

type GuestInstallProblemDetails = { reason: string; required?: string; id?: string; manifestReason?: string };

const guestInstallProblemDetail = (code: string): string => {
  switch (code) {
    case 'id-taken':
    case 'already-installed':
      return 'Another extension already uses this id.';
    case 'host-too-old':
      return 'The extension requires a newer OhPiChamber version.';
    case 'invalid-manifest':
      return 'The extension manifest is invalid.';
    case 'clone-auth-failed':
      return 'The repository requires authentication.';
    case 'clone-failed':
      return 'The extension repository could not be cloned.';
    case 'extract-failed':
      return 'The extension archive could not be extracted.';
    case 'missing-build':
      return 'The extension is missing its built files.';
    case 'reserved-id':
      return 'The extension id is reserved.';
    case 'bundled':
      return 'The extension is bundled with the host.';
    case 'invalid-opencode-plugin':
      return 'The package is an OpenCode plugin, not an OhPiChamber extension.';
    case 'not-git':
      return 'The extension is not a Git install.';
    case 'swap-failed':
      return 'The extension files could not be swapped.';
    case 'not-found':
      return 'The extension is not installed.';
    default:
      return 'The extension could not be installed.';
  }
};

const sendInstallResult = <Guest>(res: Response, result: GuestInstallOutcome<Guest>) => {
  if (!result.ok) {
    const conflict = result.code === 'id-taken' || result.code === 'already-installed';
    const details: GuestInstallProblemDetails = { reason: result.code };
    if (result.code === 'host-too-old' && result.required) {
      details.required = result.required;
    }
    if (conflict && result.id) {
      details.id = result.id;
    }
    if (result.code === 'invalid-manifest' && result.reason) {
      details.manifestReason = result.reason.slice(0, 1000);
    }
    return problem(res, conflict ? 409 : 400, conflict ? 'CONFLICT' : 'INVALID_REQUEST', guestInstallProblemDetail(result.code), { details });
  }
  res.status(result.replaced ? 200 : 201).json({ guest: result.guest });
};

const declaredSettings = (guest: GuestRecord) => {
  const fields = guest.integration?.settings ?? [];
  return new Map(fields.map((field) => [field.id, field]));
};

export type GuestDeactivation = { guestId: string; guestName: string; removed?: boolean; quotaDeclared?: boolean };
export const settleGuestDeactivationListeners = (listeners: { name: string; listener: (event: GuestDeactivation) => void | boolean | Promise<void | boolean> }[]) => async (event: GuestDeactivation) => {
  const results = await Promise.allSettled(listeners.map(async ({ listener }) => listener(event)));
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      console.warn(`Failed to ${listeners[index]?.name}:`, result.reason?.message ?? result.reason);
    }
  });
};

const PANEL_SERVICE_IDLE_MS = 10 * 60_000;

const isWorkspaceResolver = (value: unknown): value is (id: string) => Promise<{ workspaceId: string; cwd: string } | null> => typeof value === 'function';

export type GuestRoutesOptions = {
  ohpichamberDataDir: string;
  ohpichamberVersion?: string | undefined;
  resolveGitBinaryForSpawn?: () => string;
  resolveOptionalProjectDirectory?: ((req: Request) => Promise<{ directory: string | null }> | { directory: string | null }) | undefined;
  resolveWorkspaceScope?: ((id: string) => Promise<{ workspaceId: string; cwd: string } | null>) | undefined;
  getSmallModelService?: () => Promise<{
    generateSmallModelText: (input: z.infer<typeof generateBodySchema> & {
      directory: string | undefined;
      preferredProviderID: string | undefined;
      preferredModelID: string | undefined;
    }) => Promise<{ text: string }>;
  }>;
  onGuestDeactivated?: (event: GuestDeactivation) => void | boolean | Promise<void | boolean>;
  onGuestActivated?: (event: { guestId: string }) => void | Promise<void>;
  onGuestsChanged?: () => void;
  watchFolderInstalls?: boolean;
  onQuotaProviderChanged?: (event: { providerId: string }) => void;
  surfaceViewerHeaders?: ((guestId: string, viewerId: string) => Record<string, string> | null) | undefined;
  trackers?: TrackerRegistry | null;
  marks?: typeof guestMarks;
};

export const registerGuestRoutes = (app: Application, {
  ohpichamberDataDir,
  ohpichamberVersion,
  resolveGitBinaryForSpawn = () => 'git',
  resolveOptionalProjectDirectory = () => ({ directory: null }),
  resolveWorkspaceScope = async (id) => ({ workspaceId: id, cwd: process.cwd() }),
  getSmallModelService,
  onGuestDeactivated = async () => false,
  onGuestActivated = async () => undefined,
  onGuestsChanged = () => undefined,
  watchFolderInstalls = false,
  onQuotaProviderChanged,
  surfaceViewerHeaders = () => null,
  trackers = null,
  marks = guestMarks,
}: GuestRoutesOptions) => {
  if (!isWorkspaceResolver(resolveWorkspaceScope)) throw new TypeError('Guest workspace scope resolver is required');
  const persistPath = extensionsPersistPath(ohpichamberDataDir);
  const authPath = guestAuthPersistPath(ohpichamberDataDir);
  const frameGrants = createGuestFrameGrants();
  const installOptions = () => ({ ohpichamberVersion, gitBinary: resolveGitBinaryForSpawn() });

  const announce = () => {
    try {
      onGuestsChanged();
    } catch (error) {
      console.warn('Failed to announce an extension change:', (hasErrorMessage(error) ? error.message : undefined) ?? error);
    }
    void packageWatch?.sync();
  };
  const announceQuotaProvider = (guestId: string) => {
    if (!onQuotaProviderChanged) return;
    const event = buildQuotaProvidersChangedEvent(guestId);
    if (!event) return;
    try {
      onQuotaProviderChanged(event.properties);
    } catch (error) {
      console.warn('Failed to announce a usage provider change:', (hasErrorMessage(error) ? error.message : undefined) ?? error);
    }
  };
  const announceQuotaProviderIfDeclared = async (guestId: string, declaredBeforeRemoval?: boolean) => {
    if (!onQuotaProviderChanged) return;
    if (declaredBeforeRemoval === true) {
      announceQuotaProvider(guestId);
      return;
    }
    let guest = null;
    try {
      guest = await findInstalledGuest(guestId, persistPath);
    } catch {
      announceQuotaProvider(guestId);
      return;
    }
    if (guest?.quota) announceQuotaProvider(guestId);
  };
  const activated = async (guestId: string, quotaDeclaredBefore?: boolean) => {
    try {
      await onGuestActivated({ guestId });
    } catch (error) {
      console.warn('Failed to apply an extension activation:', (hasErrorMessage(error) ? error.message : undefined) ?? error);
    }
    announce();
    await announceQuotaProviderIfDeclared(guestId, quotaDeclaredBefore);
  };
  const deactivated = async (event: GuestDeactivation) => {
    try {
      await onGuestDeactivated(event);
    } catch (error) {
      console.warn('Failed to apply an extension deactivation:', (hasErrorMessage(error) ? error.message : undefined) ?? error);
    }
    announce();
    await announceQuotaProviderIfDeclared(event.guestId, event.quotaDeclared);
  };
  const packageChanged = async (guestId: string, quotaDeclaredBefore?: boolean) => {
    noteGuestPackageChanged(persistPath, guestId);
    await stopGuestService(guestId);
    await activated(guestId, quotaDeclaredBefore);
  };
  const quotaDeclarationSnapshot = async () => {
    try {
      return new Set((await listInstalledGuests({ persistPath })).filter((guest) => Boolean(guest.quota)).map((guest) => guest.id));
    } catch {
      return null;
    }
  };
  const folderChanged = async (storedPath: string) => {
    const root = await fs.realpath(storedPath).catch(() => storedPath);
    const previous = lastLoadedGuestAt(root);
    const inspected = await inspectGuestPackage(root, { skipEngineCheck: true });
    if (!inspected.ok) return;
    const { id } = inspected.guest;
    if (previous && previous.id !== id) {
      await stopGuestService(previous.id);
      await deactivated({ guestId: previous.id, guestName: previous.name, quotaDeclared: Boolean(previous.quota) });
    }
    invalidateGuestCatalog(persistPath);
    const listed = (await listInstalledGuests({ persistPath })).find((guest) => guest.id === id);
    if (listed?.packageRoot !== root) return;
    await packageChanged(id, previous?.id === id ? Boolean(previous.quota) : undefined);
  };
  const packageWatch = watchFolderInstalls
    ? createGuestPackageWatch({
      listFolderInstalls: async () => {
        const stored = await readExtensionStore(persistPath);
        return stored.paths.filter((storedPath) => (stored.sources[storedPath] ?? 'path') === 'path');
      },
      onChange: (root) => void folderChanged(root).catch((error) => {
        console.warn('Failed to reload a changed extension:', error?.message ?? error);
      }),
    })
    : null;
  void packageWatch?.sync();

  const loadGuest = async (id: string | undefined) => {
    if (!isGuestPanelId(id)) {
      return null;
    }
    return findInstalledGuest(id, persistPath);
  };

  app.post('/api/guests/mentions/search', json16, async (req, res) => {
    const body = isRecord(req.body) ? req.body : {};
    const query = isString(body.query) ? body.query.slice(0, 200) : '';
    const directory = isString(body.directory) && body.directory ? body.directory : null;
    try {
      const guests = await listInstalledGuests({ persistPath });
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      const groups = await searchGuestMentions({ guests, query, directory, persistPath, signal: abort.signal });
      if (!abort.signal.aborted) res.json({ groups });
    } catch (error) {
      console.error('Failed to search extension mentions:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to search extension mentions', { title: 'Host operation failed' });
    }
  });

  app.get(/^\/api\/guests\/marks$/, async (_req, res) => {
    try {
      const guests = await listInstalledGuests({ persistPath });
      res.json({
        marks: guests.filter(mayGuestShowMarks).flatMap((guest) => marks.list(guest.id).map(({ target, mark }) => ({ guestId: guest.id, target, mark }))),
      });
    } catch (error) {
      console.error('Failed to list extension marks:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to list extension marks', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/:id/mentions/resolve', json16, async (req, res) => {
    const body = isRecord(req.body) ? req.body : {};
    const id = isString(body.id) ? body.id : '';
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The mention resolve request is invalid.', { details: { reason: 'BAD_REQUEST' } });
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.mentions || !isMentionGuest(guest)) return problem(res, 404, 'NOT_FOUND', 'The extension is not installed or does not resolve mentions.', { details: { reason: 'NOT_FOUND' } });
      const service = guest.service;
      if (!service) throw new TypeError("Cannot read properties of undefined (reading 'keepRunning')");
      res.json({ text: await resolveGuestMention({ guest: { ...guest, service }, id, persistPath }) });
    } catch (error) {
      console.warn(`[mentions] ${req.params.id}: reading a picked row failed (${(hasErrorCode(error) ? error.code : undefined) ?? 'error'})`);
      problem(res, 502, 'OPERATION_FAILED', 'The mention could not be resolved.', { title: 'Host operation failed', details: { reason: 'MENTION_FAILED' } });
    }
  });



  const storedLinkSettings = async (guests: InstalledGuest[]) => {
    if (!guests.some((guest) => guestToolLinkSettingIds(guest.tools).length > 0)) return {};
    try {
      return (await readGuestAuthStore(authPath)).guests;
    } catch (error) {
      console.warn('Failed to read extension settings for card links:', (hasErrorMessage(error) ? error.message : undefined) ?? error);
      return {};
    }
  };

  app.get('/api/guests', async (_req, res) => {
    try {
      const guests = await listInstalledGuests({ persistPath });
      const stored = await storedLinkSettings(guests);
      res.json({
        guests: guests.map((guest) => toPublicGuest(withGuestUpdate(guest, persistPath), toolLinkSettingsOf(stored[guest.id], guest))),

      });
    } catch (error) {
      console.error('Failed to list guests:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to list guests', { title: 'Host operation failed' });
    }
  });





  app.post<JsonValue | undefined>('/api/guests', json16, async (req, res) => {
    try {
      const request = parseInstallRequest(req.body);
      if (!request) {
        const hasUrl = isRecord(req.body) && isString(req.body.url);
        return problem(res, 400, 'INVALID_REQUEST', hasUrl ? 'The extension URL is invalid.' : 'The extension path is invalid.', { details: { reason: hasUrl ? 'invalid-url' : 'invalid-path' } });
      }
      const folders = readInstallFolders(isRecord(req.body) ? req.body.folders : undefined);
      if (folders === null) return problem(res, 400, 'INVALID_REQUEST', 'The extension folders must be absolute paths.', { details: { reason: 'invalid-folders' } });
      const declaredBefore = await quotaDeclarationSnapshot();
      const result = await installGuest(request, persistPath, { ...installOptions(), folders });
      if (result.ok) await packageChanged(result.guest.id, declaredBefore === null ? undefined : declaredBefore.has(result.guest.id));
      sendInstallResult(res, result);
    } catch (error) {
      console.error('Failed to install guest:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to install guest', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/upload', async (req, res) => {
    try {
      const folders = readUploadFolders(req.query?.folders);
      if (folders === null) return problem(res, 400, 'INVALID_REQUEST', 'The extension folders must be absolute paths.', { details: { reason: 'invalid-folders' } });
      const body = await readGuestUploadBody(req, guestUploadMaxBytes());
      if (!body.ok) {
        return problem(res, body.status, problemCodeForStatus(body.status), body.status === 415 ? 'The upload must be application/octet-stream.' : 'The uploaded archive is too large.', { details: { reason: body.error } });
      }
      const replace = req.query?.replace === 'true';
      const declaredBefore = await quotaDeclarationSnapshot();
      const result = await installGuestFromZipBuffer(body.buffer, persistPath, { ohpichamberVersion, replace, folders });
      if (result.ok) await packageChanged(result.guest.id, declaredBefore === null ? undefined : declaredBefore.has(result.guest.id));
      sendInstallResult(res, result);
    } catch (error) {
      console.error('Failed to install uploaded guest:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to install guest', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/updates/check', json16, async (req, res) => {
    try {
      const parsed = updateCheckBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The update check request is invalid.', { details: { reason: 'invalid-request' } });
      }
      const updates = await checkAllGuestUpdates({
        persistPath,
        force: Boolean(parsed.data.force),
        gitBinary: resolveGitBinaryForSpawn(),
      });
      res.json({ updates });
    } catch (error) {
      console.error('Failed to check guest updates:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to check guest updates', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/:id/update', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const result = await updateGuest({
        guest,
        origin: guest.gitOrigin,
        persistPath,
        ...installOptions(),
      });
      if (!result.ok) {
        const details: GuestInstallProblemDetails = { reason: result.code };
        if (result.code === 'host-too-old' && result.required) {
          details.required = result.required;
        }
        return problem(res, 400, 'INVALID_REQUEST', guestInstallProblemDetail(result.code), { details });
      }
      await packageChanged(guest.id, Boolean(guest.quota));
      const next = await loadGuest(guest.id);
      if (!next) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      res.json({ guest: toPublicGuest(withGuestUpdate(next, persistPath)) });
    } catch (error) {
      console.error('Failed to update guest:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to update guest', { title: 'Host operation failed' });
    }
  });

  app.delete('/api/guests/:id', async (req, res) => {
    try {
      const id = req.params.id;
      if (!isGuestPanelId(id)) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const removed = await loadGuest(id);
      const result = await uninstallGuest(id, persistPath);
      if (!result.ok) {
        const status = result.code === 'bundled' ? 400 : 404;
        return problem(res, status, status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST', guestInstallProblemDetail(result.code), { details: { reason: result.code } });
      }
      await forgetGuestAuth(id, authPath);
      await deactivated({ guestId: id, guestName: removed?.name ?? id, removed: true, quotaDeclared: Boolean(removed?.quota) });
      res.status(204).end();
    } catch (error) {
      console.error('Failed to uninstall guest:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to uninstall guest', { title: 'Host operation failed' });
    }
  });

  app.get('/api/guests/:id/oauth/status', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const origin = requestOrigin(req);
      const stored = await takeUsableGuestAuth(guest, authPath);
      const auth = resolveIntegrationAuth(guest.integration ?? {});
      res.json({
        ...await toGuestAuthResponse(guest.integration, stored, trackers),
        redirectUri: auth === 'oauth' && origin ? guestRedirectUri(origin, guest.id) : '',
      });
    } catch (error) {
      console.error('Failed to read guest oauth status:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to read guest oauth status', { title: 'Host operation failed' });
    }
  });

  app.put('/api/guests/:id/oauth/client', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      if (resolveIntegrationAuth(guest.integration) !== 'oauth') {
        return problem(res, 400, 'INVALID_REQUEST', 'The extension does not use OAuth integration.', { details: { reason: 'NO_INTEGRATION' } });
      }
      const parsed = clientBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The OAuth client credentials are invalid.', { details: { reason: 'invalid-client' } });
      }
      const stored = await saveGuestOAuthClient({
        guest,
        persistPath: authPath,
        clientId: parsed.data.clientId,
        clientSecret: parsed.data.clientSecret,
      });
      res.json(toPublicGuestAuth(stored, guest.integration));
    } catch (error) {
      console.error('Failed to save guest oauth client:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to save guest oauth client', { title: 'Host operation failed' });
    }
  });

  app.put('/api/guests/:id/token', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      if (resolveIntegrationAuth(guest.integration) !== 'token') {
        return problem(res, 400, 'INVALID_REQUEST', 'The extension does not use token authentication.', { details: { reason: 'NO_TOKEN_AUTH' } });
      }
      const parsed = tokenBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The access token is invalid.', { details: { reason: 'invalid-token' } });
      }
      await saveGuestAccessToken({ guest, persistPath: authPath, token: parsed.data.token, username: parsed.data.username });
      const stored = await getGuestAuth(guest.id, authPath);
      res.json(await toGuestAuthResponse(guest.integration, stored, trackers));
    } catch (error) {
      if (error instanceof GuestOAuthError) {
        return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: error.code } });
      }
      console.error('Failed to save guest token:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to save guest token', { title: 'Host operation failed' });
    }
  });

  app.put('/api/guests/:id/settings', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      if (!isRecord(req.body)) {
        return problem(res, 400, 'INVALID_REQUEST', 'The settings payload is invalid.', { details: { reason: 'invalid-settings' } });
      }
      const allowed = declaredSettings(guest);
      const settings: Record<string, string> = {};
      for (const [key, value] of Object.entries(req.body)) {
        if (!allowed.has(key) || !isString(value)) {
          continue;
        }
        const trimmed = value.trim().slice(0, 2000);
        if (allowed.get(key)?.secret && !trimmed) continue;
        settings[key] = trimmed;
      }
      let linkSettingsBefore = {};
      const stored = await patchGuestAuth(guest.id, (current) => {
        linkSettingsBefore = toolLinkSettingsOf(current, guest);
        return {
          settings: {
            ...Object.fromEntries(Object.entries(current?.settings ?? {}).filter(([key]) => allowed.get(key)?.secret)),
            ...settings,
          },
        };
      }, authPath);
      if (JSON.stringify(linkSettingsBefore) !== JSON.stringify(toolLinkSettingsOf(stored, guest))) announce();
      res.json(await toGuestAuthResponse(guest.integration, stored, trackers));
    } catch (error) {
      console.error('Failed to save guest settings:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to save guest settings', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/:id/oauth/start', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const auth = resolveIntegrationAuth(guest.integration);
      if (auth === 'host') {
        const started = await startHostGuestAuthorization(guest.integration, trackers);
        if (!started) {
          return problem(res, 400, 'INVALID_REQUEST', 'The extension does not declare a host integration.', { details: { reason: 'NO_INTEGRATION' } });
        }
        return res.json(started);
      }
      const origin = requestOrigin(req);
      if (!origin) {
        return problem(res, 400, 'INVALID_REQUEST', 'The request origin is missing.', { details: { reason: 'missing-origin' } });
      }
      const started = await startGuestAuthorization({ guest, persistPath: authPath, origin });
      res.json(started);
    } catch (error) {
      if (error instanceof GuestOAuthError) {
        return problem(res, 400, 'INVALID_REQUEST', error.message, { details: { reason: error.code } });
      }
      console.error('Failed to start guest oauth:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to start guest oauth', { title: 'Host operation failed' });
    }
  });

  app.get('/api/guests/:id/oauth/callback', async (req, res) => {
    const finish = (status: number, title: string, message: string) => {
      res.status(status).type('html').send(renderOauthCallbackPage({ title, message }));
    };
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return finish(404, 'Unknown extension', 'That extension is not installed.');
      }
      await consumeGuestAuthorization({
        guest,
        persistPath: authPath,
        code: queryValue(req, 'code'),
        state: queryValue(req, 'state'),
        error: queryValue(req, 'error'),
        errorDescription: queryValue(req, 'error_description'),
      });
      finish(200, 'Connected', 'You can close this tab and return to OhPiChamber.');
    } catch (error) {
      if (error instanceof GuestOAuthError) {
        return finish(400, 'Could not connect', error.message);
      }
      console.error('Failed to finish guest oauth:', error);
      finish(500, 'Could not connect', 'The authorization callback failed.');
    }
  });

  app.delete('/api/guests/:id/oauth', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      await disconnectHostGuest(guest.integration, trackers);
      await disconnectGuestAuth(guest.id, authPath);
      const stored = await getGuestAuth(guest.id, authPath);
      res.json(await toGuestAuthResponse(guest.integration, stored, trackers));
    } catch (error) {
      console.error('Failed to disconnect guest oauth:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to disconnect guest oauth', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/:id/request', json80, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.integration) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const store = await readExtensionStore(persistPath);
      if (store.disabledGuests?.[guest.id]) {
        throw new GuestOAuthError(
          `${guest.name} is disabled in Settings → Extensions.`,
          'DISABLED',
        );
      }
      if (!guest.capabilityGrants.includes('network')) {
        throw new GuestOAuthError(
          `${guest.name} has not been allowed to use external services. Review it in Settings → Extensions.`,
          'NOT_GRANTED',
        );
      }
      const parsed = requestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The proxy request is invalid.', { details: { reason: 'invalid-request' } });
      }
      const result = await proxyGuestRequest({
        guest,
        trackers,
        persistPath: authPath,
        method: parsed.data.method,
        path: parsed.data.path,
        query: parsed.data.query,
        body: parsed.data.body,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof GuestOAuthError) {
        const status = error.code === 'DISCONNECTED' ? 409 : error.code === 'RESPONSE_TOO_LARGE' ? 502 : 400;
        return problem(res, status, status === 409 ? 'CONFLICT' : status === 502 ? 'OPERATION_FAILED' : 'INVALID_REQUEST', error.message, { title: status === 502 ? 'Host operation failed' : 'Host request failed', details: { reason: error.code } });
      }
      console.error('Failed to proxy guest request:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to proxy guest request', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/:id/service/request', json80, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.service) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const parsed = serviceRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The service request is invalid.', { details: { reason: 'invalid-request' } });
      }
      const result = await proxyGuestServiceRequest({
        guestId: guest.id,
        guestName: guest.name,
        packageRoot: guest.packageRoot,
        service: guest.service,
        granted: guest.capabilityGrants,
        persistPath,
        idleStopMs: guest.service.keepRunning ? undefined : PANEL_SERVICE_IDLE_MS,
        method: parsed.data.method,
        path: parsed.data.path,
        query: parsed.data.query,
        body: parsed.data.body,
        headers: parsed.data.viewerId ? surfaceViewerHeaders(guest.id, parsed.data.viewerId) ?? undefined : undefined,
      });
      res.json(result);
    } catch (error) {
      if (error instanceof GuestServiceError) {
        const status = ['SERVICE_FAILED', 'REQUEST_FAILED', 'RESPONSE_TOO_LARGE'].includes(error.code) ? 502 : 400;
        return problem(res, status, status === 502 ? 'OPERATION_FAILED' : 'INVALID_REQUEST', error.message, { title: status === 502 ? 'Host operation failed' : 'Host request failed', details: { reason: error.code } });
      }
      console.error('Failed to proxy guest service request:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to proxy guest service request', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/:id/storage', json80, async (req, res) => {
    const parsed = guestStorageRequestSchema.safeParse(req.body);
    if (!parsed.success || !isGuestPanelId(req.params.id)) return problem(res, 400, 'INVALID_REQUEST', 'Invalid storage request.', { details: { reason: 'HOST_REJECTED' } });
    if (parsed.data.scope === 'device') return problem(res, 400, 'INVALID_REQUEST', 'Device storage is not available on this route.', { details: { reason: 'HOST_REJECTED' } });
    try {
      const result = await runGuestStorage(persistPath, req.params.id, parsed.data, async () => {
        const guest = await loadGuest(req.params.id);
        if (!guest || guest.enabled === false || !hasGuestFrame(guest)) throw new Error('Extension is unavailable.');
        if (!requestedGuestCapabilities(guest).every((capability) => guest.capabilityGrants.includes(capability))) throw new Error('Extension needs approval.');
      });
      return res.json(result);
    } catch {
      return problem(res, 400, 'INVALID_REQUEST', 'Storage operation failed. Check extension approval and storage limits.', { details: { reason: 'HOST_REJECTED' } });
    }
  });

  app.post('/api/guests/:id/files', jsonFiles, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const store = await readExtensionStore(persistPath);
      if (store.disabledGuests?.[guest.id]) {
        return problem(res, 400, 'INVALID_REQUEST', `${guest.name} is disabled in Settings → Extensions.`, { details: { reason: 'DISABLED' } });
      }
      const parsed = fileBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The file operation request is invalid.', { details: { reason: 'invalid-request' } });
      }
      const { directory } = await resolveOptionalProjectDirectory(req);
      const result = await runGuestFileOperation({
        op: parsed.data.op,
        path: parsed.data.path,
        content: parsed.data.content,
        projectDirectory: directory,
        patterns: guest.filesystem ?? [],
        grants: guest.capabilityGrants,
        homeDir: os.homedir(),
      });
      if (!result.ok) {
        return problem(res, result.code === 'NOT_FOUND' ? 404 : 400, result.code === 'NOT_FOUND' ? 'NOT_FOUND' : 'INVALID_REQUEST', result.message, { details: { reason: result.code } });
      }
      res.json({ ok: true, result: result.result });
    } catch (error) {
      console.error('Failed to run guest file operation:', (hasErrorCode(error) ? error.code : undefined) ?? (hasErrorName(error) ? error.name : undefined) ?? 'error');
      problem(res, 500, 'OPERATION_FAILED', 'Failed to run guest file operation', { title: 'Host operation failed' });
    }
  });

  app.post('/api/guests/:id/generate', jsonGenerate, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const store = await readExtensionStore(persistPath);
      if (store.disabledGuests?.[guest.id]) {
        return problem(res, 400, 'INVALID_REQUEST', `${guest.name} is disabled in Settings → Extensions.`, { details: { reason: 'DISABLED' } });
      }
      if (!guest.capabilityGrants.includes('model')) {
        return problem(res, 400, 'INVALID_REQUEST', `${guest.name} has not been allowed to use the Small Model. Review it in Settings → Extensions.`, { details: { reason: 'NOT_GRANTED' } });
      }
      const parsed = generateBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The generation request is invalid.', { details: { reason: 'invalid-request' } });
      }
      const workspace = await resolveWorkspaceScope(parsed.data.workspaceId);
      if (!workspace || workspace.workspaceId !== parsed.data.workspaceId) {
        return problem(res, 404, 'NOT_FOUND', 'The workspace is unknown.', { details: { reason: 'WORKSPACE_NOT_FOUND' } });
      }
      const directory = workspace.cwd;
      const provider = providerHeaderSchema.safeParse(req.get('x-ohpichamber-provider'));
      const composerModel = providerHeaderSchema.safeParse(req.get('x-ohpichamber-model'));
      if (!getSmallModelService) throw new TypeError('Small model service is unavailable');
      const { generateSmallModelText } = await getSmallModelService();
      let generated;
      try {
        generated = await generateSmallModelText({
          prompt: parsed.data.prompt,
          system: parsed.data.system,
          maxOutputTokens: parsed.data.maxOutputTokens,
          workspaceId: parsed.data.workspaceId,
          directory,
          preferredProviderID: provider.success ? provider.data : undefined,
          preferredModelID: provider.success && composerModel.success ? composerModel.data : undefined,
        });
      } catch (error) {
        const statusCode = Number(hasStatusCode(error) ? error.statusCode : undefined) || 500;
        if (statusCode === 404 || statusCode === 422) {
          return problem(res, 400, 'INVALID_REQUEST', 'No Small Model is available. Choose one in Settings → Sessions → Small Model.', { details: { reason: 'NO_MODEL' } });
        }
        console.error('Guest small-model generation failed:', (hasErrorMessage(error) ? error.message : undefined) ?? (hasErrorCode(error) ? error.code : undefined) ?? 'error');
        return problem(res, 502, 'OPERATION_FAILED', 'The Small Model could not complete this request.', { title: 'Host operation failed', details: { reason: 'MODEL_FAILED' } });
      }
      res.json({ ok: true, result: { text: String(generated?.text ?? '').slice(0, GUEST_GENERATE_TEXT_MAX) } });
    } catch (error) {
      console.error('Failed to run guest generation:', (hasErrorCode(error) ? error.code : undefined) ?? (hasErrorName(error) ? error.name : undefined) ?? 'error');
      problem(res, 500, 'OPERATION_FAILED', 'Failed to run guest generation', { title: 'Host operation failed' });
    }
  });

  app.get('/api/guests/:id/service/status', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.service) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      res.json({ status: getServiceStatus(guest.id) });
    } catch (error) {
      console.error('Failed to read guest service status:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to read guest service status', { title: 'Host operation failed' });
    }
  });

  app.get('/api/guests/:id/service/failure', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.service) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      res.json({ failure: getServiceFailure(guest.id) });
    } catch (error) {
      console.error('Failed to read guest service failure:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to read guest service failure', { title: 'Host operation failed' });
    }
  });

  app.put('/api/guests/:id/capabilities', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      if (guest.source === 'bundled') {
        return problem(res, 400, 'INVALID_REQUEST', 'The extension is bundled with the host.', { details: { reason: 'bundled' } });
      }
      const parsed = capabilityGrantSchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The capability grant request is invalid.', { details: { reason: 'invalid-request' } });
      }
      const requested = requestedGuestCapabilities(guest);
      const granted = parsed.data.granted;
      const matchesRequest = granted.length === requested.length && requested.every((capability) => granted.includes(capability));
      if (granted.length > 0 && !matchesRequest) {
        return problem(res, 400, 'INVALID_REQUEST', 'The granted capabilities must match the requested set.', { details: { reason: 'invalid-request' } });
      }
      const scope = guestGrantScope(guest);
      const store = await readExtensionStore(persistPath);
      const previousScope = store.capabilityScopes?.[guest.id];
      await setCapabilityGrants(guest.id, persistPath, granted, granted.length > 0 ? scope : null);
      if (granted.length === 0) {
        await stopGuestService(guest.id);
        await deactivated({ guestId: guest.id, guestName: guest.name });
      } else {
        await activated(guest.id);
      }
      if (previousScope?.apiOrigin && scope.apiOrigin && !sameCredentialTarget(previousScope, scope)) {
        await dropGuestTokens(guest.id, authPath);
      }
      const next = await loadGuest(guest.id);
      if (!next) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      res.json({ guest: toPublicGuest(next) });
    } catch (error) {
      console.error('Failed to record guest capabilities:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to record guest capabilities', { title: 'Host operation failed' });
    }
  });

  registerGuestAvailabilityRoutes(app, { persistPath, loadGuest, activated, deactivated, announce });

  app.put('/api/guests/:id/service/sockets', json16, async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.service) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      const parsed = socketOverrideBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return problem(res, 400, 'INVALID_REQUEST', 'The socket override request is invalid.', { details: { reason: 'invalid-request' } });
      }
      const declared = guest.service.permissions?.sockets ?? [];
      if (!declared.some((binding) => binding.id === parsed.data.id)) {
        return problem(res, 400, 'INVALID_REQUEST', 'Socket id is not declared by this service.', { details: { reason: 'unknown-socket' } });
      }
      await setServiceSocketOverride(
        guest.id,
        parsed.data.id,
        persistPath,
        parsed.data.path ?? null,
      );
      announce();
      const next = await loadGuest(guest.id);
      if (!next) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      res.json({ guest: toPublicGuest(next) });
    } catch (error) {
      console.error('Failed to update guest service socket path:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to update guest service socket path', { title: 'Host operation failed' });
    }
  });

  const sendGuestFile = async (res: Response, guest: InstalledGuest, rawPath: string | string[] | undefined, { token = '', packageSource, theme }: { token?: string; packageSource: string | null; theme?: QueryValue | undefined }) => {
    let relativePath;
    try {
      relativePath = decodeURIComponent(Array.isArray(rawPath) ? rawPath.join('/') : (rawPath || ''));
    } catch {
      return res.status(404).end();
    }
    const served = await resolveGuestServedFile(guest.packageRoot, relativePath, {
      hasRuntime: hasGuestFrame(guest),
    });
    if (!served) {
      return res.status(404).end();
    }
    const { filePath, contentType } = served;
    let raw;
    try {
      raw = await fs.readFile(filePath);
    } catch {
      return res.status(404).end();
    }
    const logoThemeColor = contentType === 'image/svg+xml' ? SVG_THEME_COLORS.get(isString(theme) ? theme : '') : undefined;
    const body = contentType.startsWith('text/html')
      ? injectGuestDocumentStyles(injectGuestAssetTokens(raw.toString('utf8'), token))
      : logoThemeColor ? injectSvgRootColor(raw.toString('utf8'), logoThemeColor) : raw;
    res.setHeader('Content-Type', contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const origins = guest.capabilityGrants?.includes('origins') && Array.isArray(guest.origins) ? guest.origins : [];
    res.setHeader('Content-Security-Policy', `sandbox allow-scripts; ${guestFramePolicy(packageSource, origins)}`);
    if (!res.getHeader('Access-Control-Allow-Origin')) {
      res.setHeader('Access-Control-Allow-Origin', 'null');
    }
    return res.send(body);
  };

  const packageSourceFor = (req: Request, packagePath: string) => {
    const hostHeader = guestHostSchema.safeParse(req.headers.host);
    return hostHeader.success ? `${req.protocol === 'https' ? 'https' : 'http'}://${hostHeader.data}${packagePath}` : null;
  };

  app.post('/api/guests/:id/frame-grant', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest || !hasGuestFrame(guest)) {
        return problem(res, 404, 'NOT_FOUND', 'The extension is not installed.', { details: { reason: 'not-found' } });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(frameGrants.mint(guest.id));
    } catch (error) {
      console.error('Failed to grant extension frame:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to grant extension frame', { title: 'Host operation failed' });
    }
  });

  app.get('/api/guest-files/:grant/{*filePath}', async (req, res) => {
    try {
      const guestId = frameGrants.use(req.params.grant ?? '');
      if (!guestId) {
        return res.status(403).end();
      }
      const guest = await loadGuest(guestId);
      if (!guest) {
        return res.status(404).end();
      }
      return await sendGuestFile(res, guest, req.params.filePath, {
        packageSource: packageSourceFor(req, `/api/guest-files/${req.params.grant}/`),
      });
    } catch (error) {
      console.error('Failed to serve guest asset:', error);
      res.status(500).end();
    }
  });

  app.get('/api/guests/:id/{*filePath}', async (req, res) => {
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest) {
        return res.status(404).end();
      }
      return await sendGuestFile(res, guest, req.params.filePath, {
        token: parseGuestUrlToken(req.query.oc_url_token),
        packageSource: packageSourceFor(req, `/api/guests/${guest.id}/`),
        theme: req.query.theme,
      });
    } catch (error) {
      console.error('Failed to serve guest asset:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to serve guest asset', { title: 'Host operation failed' });
    }
  });

  return { stopPackageWatch: () => packageWatch?.stop() };
};
