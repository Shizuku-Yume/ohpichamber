import type { ContextWindowMessage } from './protocol';

export type ComposerHandoff = Extract<ContextWindowMessage, { kind: 'composer' }>;
type Forwarder = (write: ComposerHandoff['write']) => void;
let forward: Forwarder | null = null;

export const setOwnerComposerForwarder = (next: Forwarder | null): void => {
  forward = next;
};

export const sendToOwnerComposer = (write: ComposerHandoff['write']): boolean => {
  if (!forward) return false;
  forward(write);
  return true;
};

export const matchesOwnerComposer = (message: ComposerHandoff, ownerId: string, target: ComposerHandoff['target']): boolean =>
  message.ownerId === ownerId && message.target.runtimeKey === target.runtimeKey
  && message.target.sessionId === target.sessionId && message.target.draftId === target.draftId;
