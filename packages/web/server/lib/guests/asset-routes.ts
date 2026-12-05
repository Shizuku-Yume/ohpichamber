import fs from 'node:fs/promises';
import { z } from 'zod';

import { guestFramePolicy } from 'ohpichamber-sdk';

import type { Application, Request, Response, QueryValue } from '../shared/http-contracts.js';
import { operationFailedProblem, reasonProblem } from '../shared/http-problem.js';
import { isString } from '../shared/guards.js';
import { redactGitText } from '../git/redaction.js';
import { hasGuestFrame, resolveGuestServedFile } from './catalog.js';
import type { InstalledGuest } from './catalog.js';
import type { GuestFrameGrants } from './frame-grants.js';
import { injectGuestAssetTokens, parseGuestUrlToken } from './html-tokens.js';
import { injectGuestDocumentStyles } from './html-styles.js';
import { injectSvgRootColor } from '../appearance/project-icon-routes.js';

const SVG_THEME_COLORS = { light: '#111111', dark: '#f5f5f5' } as const satisfies Record<string, string>;

const guestHostSchema = z.string().regex(/^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/);

export type GuestAssetRoutesOptions = {
  loadGuest: (id: string | undefined) => Promise<InstalledGuest | null>;
  frameGrants: GuestFrameGrants;
};

export const registerGuestAssetRoutes = (app: Application, { loadGuest, frameGrants }: GuestAssetRoutesOptions) => {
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
    const themeKey = isString(theme) ? theme : '';
    const logoThemeColor = contentType === 'image/svg+xml' && (themeKey === 'light' || themeKey === 'dark') ? SVG_THEME_COLORS[themeKey] : undefined;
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
        return reasonProblem(res, 404, 'The extension is not installed.', 'not-found');
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(frameGrants.mint(guest.id));
    } catch (error) {
      console.error('Failed to grant extension frame:', redactGitText(error));
      operationFailedProblem(res, 'Failed to grant extension frame');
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
      console.error('Failed to serve guest asset:', redactGitText(error));
      operationFailedProblem(res, 'Failed to serve guest asset');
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
      console.error('Failed to serve guest asset:', redactGitText(error));
      operationFailedProblem(res, 'Failed to serve guest asset');
    }
  });
};
