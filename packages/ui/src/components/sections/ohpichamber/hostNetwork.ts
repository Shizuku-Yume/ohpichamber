import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { getSettingsSurface, SETTINGS_SURFACE_QUERY } from '@/lib/settings/surface';

const networkFields = z.object({
  uiPasswordConfigured: z.boolean().optional(),
  uiPasswordSource: z.enum(['desktop-setting', 'env-or-cli', 'none']).optional(),
  listenHost: z.string().regex(/^[a-zA-Z0-9.:%_-]+$/).nullish(),
  listenPort: z.number().int().min(1).max(65535).nullish(),
  lanAccessActive: z.boolean().optional(),
  lanUrls: z.array(z.string()).optional(),
  desktopLanAccessEnabled: z.boolean().optional(),
  hasDesktopUiPassword: z.boolean().optional(),
  desktopLanAccessActive: z.boolean().optional(),
  desktopLanAccessBlockedReason: z.string().nullish(),
});

export const readHostNetwork = async (signal: AbortSignal) => {
  const response = await runtimeFetch(`/api/config/settings?${SETTINGS_SURFACE_QUERY}=${getSettingsSurface()}`, {
    method: 'GET', headers: { Accept: 'application/json' }, signal, cache: 'no-store',
  });
  if (!response.ok) throw new Error(response.statusText);
  const data = networkFields.parse(await response.json());
  const active = data.lanAccessActive ?? data.desktopLanAccessActive;
  const urls = new Set<string>();
  if (active) {
    for (const value of data.lanUrls ?? []) {
      const url = URL.parse(value);
      if (url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
        urls.add(url.origin);
      }
    }
  }
  return { ...data, active, urls: [...urls] };
};

export type HostNetwork = Awaited<ReturnType<typeof readHostNetwork>>;
