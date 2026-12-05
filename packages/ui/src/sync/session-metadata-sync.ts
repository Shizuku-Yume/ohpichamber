import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { applyCanonicalMetadataEvent } from './session-action-deps';

/**
 * Session metadata (pins, notes, folder, assist recap/suggestion) is stored by the Host.
 * The server announces metadata updates via 'ohpichamber:session-metadata'.
 * This sync owner reduces the authoritative metadata state into the active session
 * sync stores without requiring a page reload or session switch.
 */
export const subscribeSessionMetadataSync = (runtimeKey: string): (() => void) => (
 subscribeOhpichamberEvents((event) => {
  if (runtimeKey !== getRuntimeKey()) return;
  if (event.type === 'session-metadata') {
   applyCanonicalMetadataEvent(event.state);
  }
 })
);
