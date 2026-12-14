import { parseSshCommand } from './ssh-command.mjs';

export const LOCAL_HOST_ID = 'local';
export const DEFAULT_CONNECTION_TIMEOUT_SEC = 60;
const DEFAULT_LOCAL_BIND_HOST = '127.0.0.1';

export const sanitizeBindHost = (raw) => {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return DEFAULT_LOCAL_BIND_HOST;
  return ['127.0.0.1', 'localhost', '0.0.0.0'].includes(trimmed) ? trimmed : DEFAULT_LOCAL_BIND_HOST;
};

export function sanitizeStoredSecret(secret) {
  if (!secret || typeof secret !== 'object') return undefined;
  return {
    enabled: Boolean(secret.enabled),
    store: secret.store === 'settings' ? 'settings' : 'never',
    ...(typeof secret.value === 'string' && secret.value.trim() ? { value: secret.value } : {}),
  };
}

export function sanitizeForward(forward) {
  const id = typeof forward?.id === 'string' ? forward.id.trim() : '';
  if (!id) return null;
  const type = forward?.type === 'remote' || forward?.type === 'dynamic' ? forward.type : 'local';
  const normalized = {
    id,
    enabled: forward?.enabled !== false,
    type,
    ...(forward?.localHost ? { localHost: sanitizeBindHost(forward.localHost) } : {}),
    ...(Number.isFinite(forward?.localPort) ? { localPort: Number(forward.localPort) } : {}),
    ...(forward?.remoteHost ? { remoteHost: String(forward.remoteHost).trim() || '127.0.0.1' } : {}),
    ...(Number.isFinite(forward?.remotePort) ? { remotePort: Number(forward.remotePort) } : {}),
  };

  if (type === 'local' || type === 'remote') {
    if (!normalized.localPort || !normalized.remotePort) return null;
    normalized.remoteHost = normalized.remoteHost || '127.0.0.1';
    normalized.localHost = normalized.localHost || '127.0.0.1';
  }
  if (type === 'dynamic' && !normalized.localPort) {
    return null;
  }
  return normalized;
}

export function sanitizeInstance(instance) {
  const id = typeof instance?.id === 'string' ? instance.id.trim() : '';
  const sshCommand = typeof instance?.sshCommand === 'string' ? instance.sshCommand.trim() : '';
  if (!id || id === LOCAL_HOST_ID) {
    throw new Error('SSH instance id is required');
  }
  if (!sshCommand) {
    throw new Error('SSH command is required');
  }

  const parsed = parseSshCommand(sshCommand);
  const seen = new Set();
  const portForwards = Array.isArray(instance?.portForwards)
    ? instance.portForwards
      .map((forward) => sanitizeForward(forward))
      .filter((forward) => forward && !seen.has(forward.id) && seen.add(forward.id))
    : [];

  return {
    id,
    ...(typeof instance?.nickname === 'string' && instance.nickname.trim() ? { nickname: instance.nickname.trim() } : {}),
    sshCommand,
    sshParsed: parsed,
    connectionTimeoutSec: Number.isFinite(instance?.connectionTimeoutSec) && Number(instance.connectionTimeoutSec) > 0
      ? Number(instance.connectionTimeoutSec)
      : DEFAULT_CONNECTION_TIMEOUT_SEC,
    remoteOhpichamber: {
      mode: instance?.remoteOhpichamber?.mode === 'external' ? 'external' : 'managed',
      keepRunning: instance?.remoteOhpichamber?.keepRunning !== false,
      ...(Number.isFinite(instance?.remoteOhpichamber?.preferredPort) ? { preferredPort: Number(instance.remoteOhpichamber.preferredPort) } : {}),
      installMethod: ['auto', 'npm', 'bun'].includes(instance?.remoteOhpichamber?.installMethod)
        ? instance.remoteOhpichamber.installMethod
        : 'auto',
      bindHost: instance?.remoteOhpichamber?.bindHost === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1',
      uploadBundleOverSsh: Boolean(instance?.remoteOhpichamber?.uploadBundleOverSsh),
    },
    localForward: {
      bindHost: sanitizeBindHost(instance?.localForward?.bindHost),
      ...(Number.isFinite(instance?.localForward?.preferredLocalPort) ? { preferredLocalPort: Number(instance.localForward.preferredLocalPort) } : {}),
    },
    auth: {
      ...(sanitizeStoredSecret(instance?.auth?.sshPassword) ? { sshPassword: sanitizeStoredSecret(instance.auth.sshPassword) } : {}),
      ...(sanitizeStoredSecret(instance?.auth?.ohpichamberPassword) ? { ohpichamberPassword: sanitizeStoredSecret(instance.auth.ohpichamberPassword) } : {}),
    },
    portForwards,
  };
}

export function configuredOhPiChamberPassword(instance) {
  const secret = instance?.auth?.ohpichamberPassword;
  return secret?.enabled && typeof secret.value === 'string' && secret.value.trim() ? secret.value.trim() : null;
}
