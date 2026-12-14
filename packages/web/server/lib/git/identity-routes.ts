import { z } from 'zod';
import { isString } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { parsePublicGitIdentityProfile, toPublicGitIdentityProfile } from './identity-storage.js';
import type { Application } from '../shared/http-contracts.js';
import type { GitRouteDependencies } from './routes.js';
import type { FailOperation } from './network-operation-routes.js';
import { directoryQuerySchema } from './route-support.js';
import type { GitRouteContext } from './route-support.js';

const toGitIdentitySummary = (identity: { userName?: string | null; userEmail?: string | null } | null | undefined) => identity ? {
  userName: identity.userName ?? null,
  userEmail: identity.userEmail ?? null,
} : null;

const managedSshPassphrase = z.string().max(1024).regex(/^[^\0\r\n]*$/);
const managedSshBodySchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('inventory') }),
  z.strictObject({ operation: z.literal('discover'), passphrase: managedSshPassphrase.optional() }),
  z.strictObject({
    operation: z.literal('import'),
    candidateId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
    expectedFingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/),
    confirmed: z.literal(true),
    passphrase: managedSshPassphrase.optional(),
  }),
]);

export function registerManagedSshRoute(app: Application, failOperation: FailOperation, managedSshInventory: GitRouteDependencies['managedSshInventory']) {
  app.post('/api/git/managed-ssh-credentials', async (req, res) => {
    const input = parseBody(managedSshBodySchema, req, res);
    if (!input) return;
    const { operation } = input;
    const passphraseInput = 'passphrase' in input && isString(input.passphrase) ? { passphrase: input.passphrase } : {};
    res.set('Cache-Control', 'no-store');
    if (!managedSshInventory) {
      return problem(res, 501, 'OPERATION_FAILED', 'Managed SSH inventory is unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      if (operation === 'inventory') return res.json(await managedSshInventory.inventory());
      if (operation === 'discover') return res.json(await managedSshInventory.discover(passphraseInput));
      if (!('candidateId' in input) || !('expectedFingerprint' in input)) throw new TypeError('Managed SSH import input is invalid');
      return res.json(await managedSshInventory.import({
        candidateId: input.candidateId,
        expectedFingerprint: input.expectedFingerprint,
        confirmed: true,
        ...passphraseInput,
      }));
    } catch (error) {
      const errors = {
        inventory: 'The managed SSH inventory could not be read.',
        discover: 'Managed SSH keys could not be discovered.',
        import: 'The managed SSH key could not be imported.',
      };
      return failOperation(res, 'Managed SSH inventory request failed', errors[operation], error);
    }
  });
}

export function registerGitIdentityRoutes(app: Application, { lib, failOperation, logRedacted }: GitRouteContext, backfillIdentities: GitRouteDependencies['backfillIdentities']) {
  let identitiesBackfilled = false;
  app.get('/api/git/identities', async (_req, res) => {
    try {
      if (!identitiesBackfilled && backfillIdentities instanceof Function) {
        identitiesBackfilled = true;
        await backfillIdentities();
      }
      const profiles = lib.getProfiles();
      res.set('Cache-Control', 'no-store');
      res.json(profiles.map(toPublicGitIdentityProfile));
    } catch (error) {
      failOperation(res, 'Failed to list git identity profiles', 'The git identity profiles could not be listed.', error);
    }
  });

  app.post('/api/git/identities', async (req, res) => {
    const { createProfile } = lib;
    try {
      const profile = createProfile(parsePublicGitIdentityProfile(req.body));
      res.json(toPublicGitIdentityProfile(profile));
    } catch (error) {
      logRedacted('Failed to create git identity profile', error);
      problem(res, 400, 'INVALID_REQUEST', 'The git identity profile could not be created');
    }
  });

  app.put<unknown, { id: string }>('/api/git/identities/:id', async (req, res) => {
    try {
      const profile = lib.updateProfile(req.params.id, parsePublicGitIdentityProfile(req.body, req.params.id));
      res.json(toPublicGitIdentityProfile(profile));
    } catch (error) {
      logRedacted('Failed to update git identity profile', error);
      problem(res, 400, 'INVALID_REQUEST', 'The git identity profile could not be updated');
    }
  });

  app.delete<unknown, { id: string }>('/api/git/identities/:id', async (req, res) => {
    try {
      lib.deleteProfile(req.params.id);
      res.json({ success: true });
    } catch (error) {
      logRedacted('Failed to delete git identity profile', error);
      problem(res, 400, 'INVALID_REQUEST', 'The git identity profile could not be deleted');
    }
  });

  app.get('/api/git/global-identity', async (_req, res) => {
    try {
      const identity = await lib.getGlobalIdentity();
      res.json(toGitIdentitySummary(identity));
    } catch (error) {
      failOperation(res, 'Failed to get global git identity', 'The global git identity could not be read.', error);
    }
  });
}

export function registerGitLocalIdentityRoutes(app: Application, { lib, failOperation }: GitRouteContext) {
  app.get('/api/git/current-identity', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const identity = await lib.getCurrentIdentity(query.directory);
      res.json(toGitIdentitySummary(identity));
    } catch (error) {
      failOperation(res, 'Failed to get current git identity', 'The current git identity could not be read.', error, query.directory);
    }
  });

  app.get('/api/git/has-local-identity', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    try {
      const hasLocal = await lib.hasLocalIdentity(query.directory);
      res.json({ hasLocalIdentity: hasLocal });
    } catch (error) {
      failOperation(res, 'Failed to check local git identity', 'The local git identity could not be checked.', error, query.directory);
    }
  });

  app.post('/api/git/set-identity', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(z.strictObject({ profileId: z.string().trim().min(1) }), req, res);
    if (!body) return;
    try {
      if (body.profileId === 'global') {
        await lib.clearLocalIdentity(query.directory);
        const globalIdentity = await lib.getGlobalIdentity();
        const profile = globalIdentity?.userName && globalIdentity?.userEmail
          ? toPublicGitIdentityProfile({
            id: 'global',
            name: globalIdentity.userName,
            userName: globalIdentity.userName,
            userEmail: globalIdentity.userEmail,
          })
          : null;
        return res.json({ success: true, profile });
      }
      const profile = lib.getProfile(body.profileId);
      if (!profile) {
        return problem(res, 404, 'NOT_FOUND', 'The identity profile was not found');
      }
      const publicProfile = toPublicGitIdentityProfile(profile);
      await lib.setLocalIdentity(query.directory, publicProfile);
      res.json({ success: true, profile: publicProfile });
    } catch (error) {
      failOperation(res, 'Failed to set git identity', 'The git identity could not be set.', error, query.directory);
    }
  });
}
