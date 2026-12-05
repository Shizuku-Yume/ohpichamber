import { z } from 'zod';
import type { SettingsAPI, SettingsLoadResult, SettingsPayload } from '@ohpichamber/ui/lib/api/types';
import { runtimeFetch } from '@ohpichamber/ui/lib/runtime-fetch';
import { SETTINGS_SURFACE_QUERY, getSettingsSurface } from '@ohpichamber/ui/lib/settings/surface';

const SETTINGS_ENDPOINT = '/api/config/settings';




const settingsEndpoint = (): string => `${SETTINGS_ENDPOINT}?${SETTINGS_SURFACE_QUERY}=${getSettingsSurface()}`;

const sanitizePayload = (data: unknown): SettingsPayload => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid settings response');
  return data as SettingsPayload;
};

export const createWebSettingsAPI = (): SettingsAPI => ({
  async load(): Promise<SettingsLoadResult> {
    const response = await runtimeFetch(settingsEndpoint(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Failed to load settings: ${response.statusText}`);
    }

    const payload = sanitizePayload(await response.json());
    return {
      settings: payload,
      source: 'web',
    };
  },

  async save(changes: Partial<SettingsPayload>, options?: { keepalive?: boolean }): Promise<SettingsPayload> {
    const response = await runtimeFetch(settingsEndpoint(), {
      method: 'PUT',
      keepalive: options?.keepalive === true,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(changes),
    });

    if (!response.ok) {
      const body = z.object({ detail: z.string() }).safeParse(await response.json().catch(() => null));
      const detail = body.success ? body.data.detail : '';
      throw new Error(detail || response.statusText || 'Failed to save settings');
    }

    const payload = sanitizePayload(await response.json());
    return payload;
  },
});
