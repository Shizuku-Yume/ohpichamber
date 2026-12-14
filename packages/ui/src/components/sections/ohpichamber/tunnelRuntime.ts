import { type HostProblem, hostProblemDetailString, hostProblemDetailBoolean } from '@/lib/hostProblem';
import { type I18nKey } from '@/lib/i18n';
import { z } from 'zod';

export type TunnelState =
  | 'checking'
  | 'not-available'
  | 'idle'
  | 'starting'
  | 'active'
  | 'stopping'
  | 'error';

const mode = z.enum(['quick', 'managed-remote', 'managed-local', 'serve', 'funnel']);
export type TunnelMode = z.infer<typeof mode>;
const preset = z.object({ id: z.string().trim(), name: z.string().trim(), hostname: z.string() });
export type ManagedRemoteTunnelPreset = z.infer<typeof preset>;

const session = z.object({
  sessionId: z.string(),
  mode: mode.nullable(),
  status: z.enum(['active', 'inactive']),
  inactiveReason: z.string().nullish(),
  createdAt: z.number(),
  lastSeenAt: z.number(),
  expiresAt: z.number(),
  publicUrl: z.string().nullish(),
});
export type TunnelSessionRecord = z.infer<typeof session>;

const tunnelFields = z.object({
  active: z.boolean(),
  url: z.string().nullish(),
  mode: mode.optional(),
  activeTunnelMode: mode.nullish(),
  managedRemoteTunnelHostname: z.string().nullish(),
  managedRemoteTunnelPresets: z.array(preset).optional(),
  managedRemoteTunnelTokenPresetIds: z.array(z.string()).optional(),
  activeSessions: z.array(session).optional(),
  bootstrapExpiresAt: z.number().nullish(),
  localPort: z.number().nullish(),
  ttlConfig: z.object({
    bootstrapTtlMs: z.number().nullish(),
    sessionTtlMs: z.number().optional(),
  }).optional(),
});
export const tunnelStatus = tunnelFields.refine((data) => !data.active || Boolean(data.url));

export const tunnelStart = tunnelFields.omit({ active: true }).extend({
  connectUrl: z.string().nullish(),
  replacedTunnel: z.boolean().optional(),
  revokedBootstrapCount: z.number().optional(),
  invalidatedSessionCount: z.number().optional(),
});

export const tunnelCheck = z.object({
  available: z.boolean(),
  provider: z.string().nullish(),
  dependency: z.string().nullish(),
  installCommand: z.string().nullish(),
  platform: z.string().nullish(),
});
export type TunnelCheckResponse = z.infer<typeof tunnelCheck>;

const provider = z.object({
  provider: z.string().min(1),
  modes: z.array(z.object({
    key: mode,
    httpsPorts: z.array(z.number()).optional(),
  })).optional(),
});
export const tunnelProviders = z.object({ providers: z.array(provider) });
export type TunnelProviderCapability = z.infer<typeof provider>;

export type TunnelReadError =
  | 'settings.ohpichamber.tunnel.state.locked'
  | 'settings.ohpichamber.tunnel.state.passwordRequired'
  | 'settings.ohpichamber.tunnel.state.notReady'
  | 'settings.ohpichamber.tunnel.toast.checkAvailabilityFailed'
  | 'settings.ohpichamber.tunnel.state.refreshFailed';

export const tunnelErrorKey = (problem?: HostProblem): TunnelReadError | null => {
  const reason = hostProblemDetailString(problem, 'reason');
  if (reason === 'tunnel_locked' || hostProblemDetailBoolean(problem, 'tunnelLocked')) {
    return 'settings.ohpichamber.tunnel.state.locked';
  }
  if (reason === 'ui_password_required') return 'settings.ohpichamber.tunnel.state.passwordRequired';
  if (reason === 'missing_dependency' || reason === 'startup_failed' || reason === 'tunnel_not_ready') {
    return 'settings.ohpichamber.tunnel.state.notReady';
  }
  return null;
};

export const TUNNEL_MODE_OPTIONS: Array<{ value: TunnelMode; labelKey: I18nKey; tooltipKey: I18nKey }> = [
  {
    value: 'quick',
    labelKey: 'settings.ohpichamber.tunnel.option.mode.quick.label',
    tooltipKey: 'settings.ohpichamber.tunnel.option.mode.quick.tooltip',
  },
  {
    value: 'managed-remote',
    labelKey: 'settings.ohpichamber.tunnel.option.mode.managedRemote.label',
    tooltipKey: 'settings.ohpichamber.tunnel.option.mode.managedRemote.tooltip',
  },
  {
    value: 'managed-local',
    labelKey: 'settings.ohpichamber.tunnel.option.mode.managedLocal.label',
    tooltipKey: 'settings.ohpichamber.tunnel.option.mode.managedLocal.tooltip',
  },
  {
    value: 'serve',
    labelKey: 'settings.ohpichamber.tunnel.option.mode.serve.label',
    tooltipKey: 'settings.ohpichamber.tunnel.option.mode.serve.tooltip',
  },
  {
    value: 'funnel',
    labelKey: 'settings.ohpichamber.tunnel.option.mode.funnel.label',
    tooltipKey: 'settings.ohpichamber.tunnel.option.mode.funnel.tooltip',
  },
];

export const toUiTunnelMode = (value: string | null | undefined) => mode.safeParse(value).data ?? 'quick';

export const normalizePresetHostname = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }

  try {
    const parsed = trimmed.includes('://') ? new URL(trimmed) : new URL(`https://${trimmed}`);
    return parsed.hostname.trim().toLowerCase();
  } catch {
    return trimmed.toLowerCase();
  }
};

export const sanitizePresets = (presets: ManagedRemoteTunnelPreset[] = []) => {
  const seenIds = new Set<string>();
  const seenHosts = new Set<string>();
  const result: ManagedRemoteTunnelPreset[] = [];

  for (const { id, name, hostname: rawHost } of presets) {
    const hostname = normalizePresetHostname(rawHost);
    if (!id || !name || !hostname) {
      continue;
    }
    if (seenIds.has(id) || seenHosts.has(hostname)) {
      continue;
    }
    seenIds.add(id);
    seenHosts.add(hostname);
    result.push({ id, name, hostname });
  }

  return result;
};
