import { type I18nKey } from '@/lib/i18n';
import { type DesktopSshInstance } from '@/lib/desktopSsh';

export const randomPort = (): number => {
  return Math.floor(20000 + Math.random() * 30000);
};

export const isPortInUseError = (error: unknown): boolean => {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return message.includes('address already in use') || message.includes('eaddrinuse') || message.includes('port already in use');
};

export const phaseLabelKey = (phase?: string): I18nKey => {
  switch (phase) {
    case 'config_resolved':
      return 'settings.remoteInstances.page.phase.resolvingConfiguration';
    case 'auth_check':
      return 'settings.remoteInstances.page.phase.checkingAuth';
    case 'master_connecting':
      return 'settings.remoteInstances.page.phase.establishingSsh';
    case 'remote_probe':
      return 'settings.remoteInstances.page.phase.probingRemote';
    case 'installing':
      return 'settings.remoteInstances.page.phase.installingOhPiChamber';
    case 'updating':
      return 'settings.remoteInstances.page.phase.updatingOhPiChamber';
    case 'server_detecting':
      return 'settings.remoteInstances.page.phase.detectingServer';
    case 'server_starting':
      return 'settings.remoteInstances.page.phase.startingServer';
    case 'forwarding':
      return 'settings.remoteInstances.page.phase.forwardingPorts';
    case 'ready':
      return 'settings.remoteInstances.sidebar.phase.ready';
    case 'degraded':
      return 'settings.remoteInstances.page.phase.reconnecting';
    case 'error':
      return 'settings.remoteInstances.sidebar.phase.error';
    default:
      return 'settings.remoteInstances.sidebar.phase.idle';
  }
};

const CONNECTING_PHASES = new Set<string>([
  'config_resolved',
  'auth_check',
  'master_connecting',
  'remote_probe',
  'installing',
  'updating',
  'server_detecting',
  'server_starting',
  'forwarding',
]);

export const isConnectingPhase = (phase?: string): boolean => {
  return Boolean(phase && CONNECTING_PHASES.has(phase));
};

type InstanceState = 'idle' | 'connecting' | 'ready' | 'error';

export const instanceState = (phase?: string): InstanceState => {
  if (phase === 'ready') return 'ready';
  if (phase === 'error') return 'error';
  if (phase === 'degraded' || isConnectingPhase(phase)) return 'connecting';
  return 'idle';
};

export const instanceStateLabelKey = (state: InstanceState): I18nKey => {
  switch (state) {
    case 'ready':
      return 'settings.remoteInstances.page.state.ready';
    case 'connecting':
      return 'settings.remoteInstances.page.state.connecting';
    case 'error':
      return 'settings.remoteInstances.page.state.problem';
    default:
      return 'settings.remoteInstances.page.state.notConnected';
  }
};

export type ErrorRemedy = 'uiPassword' | 'localPort' | 'noRuntime' | 'noOpencode' | 'externalPort' | null;

export const errorRemedy = (detail?: string): ErrorRemedy => {
  const text = (detail || '').toLowerCase();
  if (!text) return null;
  if (text.includes('ui authentication') || text.includes('ui password')) return 'uiPassword';
  if (text.includes('already in use') || text.includes('eaddrinuse')) return 'localPort';
  if (text.includes('neither bun nor npm')) return 'noRuntime';
  if (text.includes('opencode cli is not installed')) return 'noOpencode';
  if (text.includes('requires a ui password')) return 'uiPassword';
  if (text.includes('preferred remote ohpichamber port')) return 'externalPort';
  return null;
};

const REMEDY_HINT_KEYS = {
  noRuntime: 'settings.remoteInstances.page.error.hint.noRuntime',
  noOpencode: 'settings.remoteInstances.page.error.hint.noOpencode',
} satisfies Record<string, I18nKey>;

export const remedyHintKey = (remedy: ErrorRemedy): I18nKey | null => {
  if (remedy === 'noRuntime') return REMEDY_HINT_KEYS.noRuntime;
  if (remedy === 'noOpencode') return REMEDY_HINT_KEYS.noOpencode;
  return null;
};

export const phaseDotClass = (phase?: string): string => {
  if (phase === 'ready') {
    return 'bg-[var(--status-success)]';
  }
  if (phase === 'error') {
    return 'bg-[var(--status-error)]';
  }
  if (phase === 'degraded' || isConnectingPhase(phase)) {
    return 'bg-[var(--status-warning)]';
  }
  return 'bg-muted-foreground/40';
};

export const suggestConcreteHost = (pattern: string): string => {
  const value = pattern.trim().replace(/\*/g, 'host').replace(/\?/g, 'x');
  return value || 'user@host';
};

export const formatLogLine = (line: string): string => {
  const match = line.match(/^\[(\d{10,})\]\s*(?:\[([A-Z]+)\]\s*)?(.*)$/);
  if (!match) {
    return line;
  }

  const millis = Number(match[1]);
  const iso = Number.isFinite(millis) ? new Date(millis).toISOString() : match[1];
  const level = (match[2] || 'INFO').toUpperCase();
  const message = match[3] || '';
  return `[${iso}] [${level}] ${message}`;
};

export const normalizeForSave = (instance: DesktopSshInstance): DesktopSshInstance => {
  const trimmedCommand = instance.sshCommand.trim();
  const nickname = instance.nickname?.trim();
  const forwards = instance.portForwards.map((forward) => ({
    ...forward,
    localHost: forward.localHost?.trim() || '127.0.0.1',
    localPort: typeof forward.localPort === 'number' ? Math.max(1, Math.min(65535, Math.round(forward.localPort))) : undefined,
    remoteHost: forward.remoteHost?.trim(),
    remotePort:
      typeof forward.remotePort === 'number'
        ? Math.max(1, Math.min(65535, Math.round(forward.remotePort)))
        : undefined,
  }));

  return {
    ...instance,
    sshCommand: trimmedCommand,
    ...(nickname ? { nickname } : { nickname: undefined }),
    connectionTimeoutSec: Math.max(5, Math.min(240, Math.round(instance.connectionTimeoutSec || 60))),
    localForward: {
      ...instance.localForward,
      bindHost:
        instance.localForward.bindHost === 'localhost' ||
          instance.localForward.bindHost === '0.0.0.0'
          ? instance.localForward.bindHost
          : '127.0.0.1',
      preferredLocalPort:
        typeof instance.localForward.preferredLocalPort === 'number'
          ? Math.max(1, Math.min(65535, Math.round(instance.localForward.preferredLocalPort)))
          : undefined,
    },
    remoteOhpichamber: {
      ...instance.remoteOhpichamber,
      preferredPort:
        typeof instance.remoteOhpichamber.preferredPort === 'number'
          ? Math.max(1, Math.min(65535, Math.round(instance.remoteOhpichamber.preferredPort)))
          : undefined,
    },
    portForwards: forwards,
  };
};
