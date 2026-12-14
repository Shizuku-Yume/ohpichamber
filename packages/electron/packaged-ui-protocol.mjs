import { net as electronNet } from 'electron';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { installPackagedUiRequestHandler, shouldUsePackagedUi } from './early-startup.mjs';
import { isPackagedUiRuntimeRequest } from './packaged-ui-routing.mjs';
import { RUNTIME_CONFIG_SCRIPT, RUNTIME_CONFIG_SCRIPT_PATHNAME, injectRuntimeConfig } from './packaged-runtime-config.mjs';

/**
 * @param {object} deps
 * @param {() => string} deps.resolveWebDistDir
 * @param {ReturnType<typeof import('./packaged-runtime-config.mjs').createRuntimeConfigGate>} deps.runtimeConfigGate
 */
export const createPackagedUiProtocol = ({ resolveWebDistDir, runtimeConfigGate }) => {
  const injectRuntimeConfigIntoHtml = (html) => injectRuntimeConfig(html, { pending: runtimeConfigGate.isHeld() });

  const registerPackagedUiProtocol = () => {
    if (!shouldUsePackagedUi()) return;
    installPackagedUiRequestHandler(async (request) => {
      if (isPackagedUiRuntimeRequest(request.url)) {
        // Runtime requests must already target the per-window injected HTTP base.
        // A shared protocol handler cannot infer which window/runtime owns a
        // relative request, so fail closed instead of serving the app shell or
        // forwarding credentials to the wrong host.
        return Response.json(
          { error: { code: 'runtime_unavailable' } },
          { status: 503, headers: { 'x-ohpichamber-error': 'runtime-unavailable' } },
        );
      }

      if (new URL(request.url).pathname === RUNTIME_CONFIG_SCRIPT_PATHNAME) {
        await runtimeConfigGate.whenReleased();
        return new Response(RUNTIME_CONFIG_SCRIPT, {
          headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }

      const distPath = resolveWebDistDir();
      let requestedPath = '/index.html';
      try {
        const url = new URL(request.url);
        requestedPath = decodeURIComponent(url.pathname || '/index.html');
      } catch {
        requestedPath = '/index.html';
      }
      const normalized = path.normalize(requestedPath).replace(/^([/\\])+/, '');
      const candidate = path.join(distPath, normalized || 'index.html');
      const relative = path.relative(distPath, candidate);
      const isInsideDist = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
      const filePath = isInsideDist ? candidate : path.join(distPath, 'index.html');
      try {
        const info = await fsp.stat(filePath);
        if (info.isFile()) {
          if (filePath.endsWith('.html')) {
            const html = await fsp.readFile(filePath, 'utf8');
            const body = injectRuntimeConfigIntoHtml(html);
            // index.html must never be cached: it names the hashed asset
            // bundles, and a cached copy keeps a freshly installed build
            // loading the previous version's UI from the renderer disk cache.
            return new Response(body, {
              headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store',
              },
            });
          }
          return electronNet.fetch(pathToFileURL(filePath).toString());
        }
      } catch {
        void 0;
      }
      const indexPath = path.join(distPath, 'index.html');
      const html = await fsp.readFile(indexPath, 'utf8');
      const body = injectRuntimeConfigIntoHtml(html);
      return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    });
  };

  return { registerPackagedUiProtocol };
};
