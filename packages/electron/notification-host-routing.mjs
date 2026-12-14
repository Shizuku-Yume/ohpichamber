
import { z } from 'zod';

const HOST_RUNTIME_KEY_PREFIX = 'host:';
const URL_RUNTIME_KEY_PREFIX = 'url:';

const LOCAL_HOST_ENTRY_ID = 'local';

const optionalString = z.string().catch('').transform((value) => value.trim());

export const readTrimmedString = (value) => optionalString.parse(value);

const notificationInput = z.looseObject({});

const runtimeKeyForHostUrl = (raw) => {
  const trimmed = readTrimmedString(raw);
  if (!trimmed) return '';
  try {
    const url = new URL(trimmed);
    url.hash = '';
    url.search = '';
    return `${URL_RUNTIME_KEY_PREFIX}${url.toString().replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
};

export const resolveHostEntryForRuntimeKey = (rawKey, { hosts, localUrl, localClientToken }) => {
  const key = readTrimmedString(rawKey);
  if (!key) return null;
  if (key === LOCAL_HOST_ENTRY_ID) {
    if (!localUrl) return null;
    return { id: LOCAL_HOST_ENTRY_ID, url: localUrl, clientToken: localClientToken || '', requestHeaders: {} };
  }
  if (key.startsWith(HOST_RUNTIME_KEY_PREFIX)) {
    const hostId = key.slice(HOST_RUNTIME_KEY_PREFIX.length);
    return (Array.isArray(hosts) ? hosts : []).find((entry) => entry?.id === hostId) || null;
  }
  if (key.startsWith(URL_RUNTIME_KEY_PREFIX)) {
    return (Array.isArray(hosts) ? hosts : []).find((entry) => runtimeKeyForHostUrl(entry?.apiUrl || entry?.url) === key) || null;
  }
  return null;
};

export const findReusableHostWindowIndex = (windows, hostId, { hosts, localUrl, localClientToken }) => {
  let tagMatch = -1;
  for (let index = 0; index < windows.length; index += 1) {
    const window = windows[index];
    if (!window) continue;
    const reported = readTrimmedString(window.runtimeKey);
    if (reported) {
      if (resolveHostEntryForRuntimeKey(reported, { hosts, localUrl, localClientToken })?.id === hostId) return index;
      continue;
    }
    if (tagMatch < 0 && readTrimmedString(window.hostWindowId) === hostId) tagMatch = index;
  }
  return tagMatch;
};

export const runtimeKeyForDeepLinkHost = (rawHostId) => {
  const hostId = readTrimmedString(rawHostId);
  if (!hostId) return '';
  return hostId === LOCAL_HOST_ENTRY_ID ? LOCAL_HOST_ENTRY_ID : `${HOST_RUNTIME_KEY_PREFIX}${hostId}`;
};

export const resolveSenderHostId = ({ runtimeKey, hostWindowId }, { hosts, localUrl, localClientToken }) => {
  const reported = readTrimmedString(runtimeKey);
  if (!reported) return readTrimmedString(hostWindowId) || null;
  return resolveHostEntryForRuntimeKey(reported, { hosts, localUrl, localClientToken })?.id || null;
};

export const resolveWindowHostId = (window, context) => (window && !window.isDestroyed()
  ? resolveSenderHostId({ runtimeKey: window.__ocRuntimeKey, hostWindowId: window.__ocHostWindowId }, context)
  : null);

export const resolveForwardedNotificationRuntimeKey = ({ runtimeKey, hostWindowId }) => {
  const hostId = readTrimmedString(hostWindowId);
  if (hostId) return runtimeKeyForDeepLinkHost(hostId);
  return readTrimmedString(runtimeKey);
};

export const normalizeNotificationInput = (raw) => {
  const input = notificationInput.parse(raw);
  const payload = notificationInput.safeParse(input.payload);
  return payload.success ? { ...input, ...payload.data } : input;
};

export const stampForwardedNotification = (rawInput, hostWindowId) => {
  const { payload: _nested, ...flat } = normalizeNotificationInput(rawInput);
  return {
    ...flat,
    runtimeKey: resolveForwardedNotificationRuntimeKey({
      runtimeKey: flat.runtimeKey,
      hostWindowId,
    }),
  };
};

const identifier = /^[A-Za-z0-9_-]{1,128}$/;
const pullRequest = /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}\/pull\/[1-9]\d{0,14}$/i;

export const notificationOpenSessionPayload = (payload) => {
  const sessionId = readTrimmedString(payload?.sessionId);
  if (!identifier.test(sessionId)) return null;
  const messageId = readTrimmedString(payload?.messageId);
  const runtimeKey = readTrimmedString(payload?.runtimeKey);
  const directory = readTrimmedString(payload?.directory) || null;
  return {
    sessionId, directory,
    ...(identifier.test(messageId) ? { messageId } : {}),
    ...(runtimeKey ? { runtimeKey } : {}),
  };
};

export const readTrackerItemTarget = (payload) => {
  const url = readTrimmedString(payload?.itemUrl);
  if (payload?.kind !== 'pull-request' || !pullRequest.test(url) || new URL(url).href !== url) return null;
  const runtimeKey = readTrimmedString(payload.runtimeKey);
  return runtimeKey ? { url, runtimeKey } : null;
};

// Deliver only after the chosen window reports its runtime. An in-place
// switch between the OS click and the report must never reroute the item.
export const createTrackerItemHandoffs = ({ hostRoutingContext, emitToWindow, now = Date.now }) => {
  const pending = new WeakMap();
  const flush = (window) => {
    const request = pending.get(window);
    const runtimeKey = readTrimmedString(window?.__ocRuntimeKey);
    if (!request || !runtimeKey) return;
    pending.delete(window);
    if (now() - request.at >= 60_000 || resolveWindowHostId(window, hostRoutingContext()) !== request.hostId) return;
    emitToWindow(window, 'ohpichamber:open-tracker-item', { url: request.url, runtimeKey });
  };
  return {
    flush,
    deliver(window, hostId, url) {
      if (!window || window.isDestroyed() || window.__ocMiniChat || window.__ocContextWindowOwnerId || window.__ocIdleUpdate) return;
      pending.set(window, { hostId, url, at: now() });
      flush(window);
    },
  };
};
