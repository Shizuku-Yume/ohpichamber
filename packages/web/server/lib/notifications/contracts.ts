export type { SessionMetadata as StoredSessionMetadata } from '../ohpichamber-sessions/session-metadata-store.js';

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue | undefined };

export interface SessionRecords {
  [session: string]: JsonValue | undefined;
}

export type PushSettings = {
  vapidKeys?: unknown;
  publicOrigin?: unknown;
};

export interface NotificationPayload {
  messageId?: string;
  itemUrl?: string;
  title?: string;
  body?: string | undefined;
  tag?: string | undefined;
  kind?: string;
  sessionId?: string | undefined;
  directory?: string | undefined;
  requireHidden?: boolean;
  showWhenFocused?: boolean;
  toastOnly?: boolean;
}

export interface NotificationUiEvent {
  type: 'ohpichamber:notification';
  properties: NotificationPayload & {
    desktopNotificationDelivered: boolean;
    desktopStdoutActive: boolean;
  };
}

export interface SseWriter {
  write: (chunk: string) => void;
}
