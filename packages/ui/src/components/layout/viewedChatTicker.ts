import { everyInterval } from '@/lib/timing/everyInterval';
import { markSessionViewed } from '@/sync/notification-store';
import { setExternallyViewedSession } from '@/sync/stream-lifecycle';

export const VIEWED_CHAT_TICK_MS = 10_000;

type Registration = {
  directory: string;
  sessionId: string;
  count: number;
};

const registrations = new Map<string, Registration>();
let stopActiveTicker: (() => void) | null = null;
let listenersAttached = false;

const keyOf = (directory: string, sessionId: string): string => `${directory}\u0000${sessionId}`;

const windowIsAttentive = (): boolean => (
  document.visibilityState !== 'hidden' && document.hasFocus()
);

const evaluateRegistration = (registration: Registration, attentive: boolean): void => {
  if (attentive) {
    markSessionViewed(registration.sessionId);
    setExternallyViewedSession(registration.directory, registration.sessionId, true);
  } else {
    setExternallyViewedSession(registration.directory, registration.sessionId, false);
  }
};

const evaluate = (): void => {
  const attentive = windowIsAttentive();
  for (const registration of registrations.values()) {
    evaluateRegistration(registration, attentive);
  }
};

const stopTicker = (): void => {
  stopActiveTicker?.();
  stopActiveTicker = null;
};

const syncTicker = (): void => {
  if (registrations.size === 0 || !windowIsAttentive()) {
    stopTicker();
    return;
  }
  if (stopActiveTicker === null) {
    stopActiveTicker = everyInterval(VIEWED_CHAT_TICK_MS, evaluate);
  }
};

const onAttentionChange = (): void => {
  evaluate();
  syncTicker();
};

const attachListeners = (): void => {
  if (listenersAttached) return;
  listenersAttached = true;
  window.addEventListener('focus', onAttentionChange);
  window.addEventListener('blur', onAttentionChange);
  document.addEventListener('visibilitychange', onAttentionChange);
};

const detachListeners = (): void => {
  if (!listenersAttached) return;
  listenersAttached = false;
  window.removeEventListener('focus', onAttentionChange);
  window.removeEventListener('blur', onAttentionChange);
  document.removeEventListener('visibilitychange', onAttentionChange);
};

export const registerViewedChat = (directory: string, sessionId: string): (() => void) => {
  const key = keyOf(directory, sessionId);
  let registration = registrations.get(key);
  if (registration) {
    registration.count += 1;
  } else {
    registration = { directory, sessionId, count: 1 };
    registrations.set(key, registration);
  }
  attachListeners();
  evaluateRegistration(registration, windowIsAttentive());
  syncTicker();

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = registrations.get(key);
    if (!current) return;
    current.count -= 1;
    if (current.count > 0) return;
    registrations.delete(key);
    setExternallyViewedSession(directory, sessionId, false);
    if (registrations.size === 0) {
      stopTicker();
      detachListeners();
    }
  };
};
