import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AgentSessionEvent } from '@oh-my-pi/pi-coding-agent/session/agent-session-events';
import type { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import type { SessionEntry } from '@oh-my-pi/pi-coding-agent/session/session-entries';
import {
  EntityIdSchema, JsonObjectSchema, PromptAttachmentSchema, SessionMentionSchema, type JsonObject,
  type PromptContext, type SessionMention,
} from '@ohpichamber/agent-contract';

export type NativeMessage = Extract<AgentSessionEvent, { type: 'message_start' }>['message'];
export type VisibleMessage = Extract<NativeMessage, { role: 'user' | 'assistant' | 'toolResult' }>;
export function sessionMentions(context: readonly PromptContext[]): SessionMention[] {
  return context.flatMap(item => {
    if (item.kind !== 'context') return [];
    const parsed = SessionMentionSchema.safeParse(item.metadata.ohpichamberContext);
    return parsed.success ? [parsed.data] : [];
  });
}
export interface PromptContextEntry { text: string; metadata: JsonObject }
export function promptContextEntries(context: readonly PromptContext[]): PromptContextEntry[] {
  return context.flatMap(item => item.kind === 'context' ? [{ text: item.text, metadata: item.metadata }] : []);
}
export const REF_TYPE = 'ohpichamber.canonical.v1';
export const RUN_TYPE = 'ohpichamber.run.v1';
export const WORKER_RUN_TYPE = 'ohpichamber.worker-run.v1';
export const TURN_TYPE = 'ohpichamber.turn.v1';
export const ReferenceSchema = z.strictObject({
  nativeEntryId: EntityIdSchema, messageId: EntityIdSchema, turnId: EntityIdSchema,
  runId: EntityIdSchema, userMessageId: EntityIdSchema, /** Written by earlier builds for a turn it authored no user message for; read only. */ virtualUser: z.boolean().optional(),
  attachments: z.array(PromptAttachmentSchema),
  sessionMentions: z.array(SessionMentionSchema).optional(),
  contextEntries: z.array(z.strictObject({ text: z.string(), metadata: JsonObjectSchema })).optional(),
});
export type Reference = z.infer<typeof ReferenceSchema>;
export const BRANCH_TYPE = 'ohpichamber.branch.v1';
const BranchSelectionSchema = z.strictObject({ restoreLeafId: EntityIdSchema.nullable(), revertedMessageId: EntityIdSchema.nullable() });
export type BranchSelection = z.infer<typeof BranchSelectionSchema>;

export function opaqueNativeId(kind: 'message' | 'turn' | 'run', sessionId: string, entryId: string): string {
  return `${kind}:${createHash('sha256').update(JSON.stringify([sessionId, kind, entryId])).digest('hex')}`;
}

/** References are tree-wide: selecting an ancestor must not discard its public identity. */
export function nativeReferences(manager: SessionManager): Map<string, Reference> {
  const references = new Map<string, Reference>();
  for (const entry of manager.getEntries()) if (entry.type === 'custom' && entry.customType === REF_TYPE) {
    const reference = ReferenceSchema.parse(entry.data);
    references.set(reference.nativeEntryId, reference);
  }
  return references;
}

export function resolveCanonicalMessage(manager: SessionManager, sessionId: string, messageId: string, selectedOnly = false): string | null {
  const references = nativeReferences(manager);
  for (const entry of selectedOnly ? manager.getBranch() : manager.getEntries()) {
    if (entry.type === 'custom_message' && entry.customType === 'rewind-report') {
      if (opaqueNativeId('message', sessionId, entry.id) === messageId) return entry.id;
    }
    if (entry.type !== 'message' || !visible(entry.message)) continue;
    if ((references.get(entry.id)?.messageId ?? opaqueNativeId('message', sessionId, entry.id)) === messageId) return entry.id;
  }
  return null;
}

export function selectedBranchRevert(branch: readonly SessionEntry[]): BranchSelection | null {
  for (let index = branch.length - 1; index >= 0; index--) {
    const entry = branch[index];
    if (entry.type === 'message' && visible(entry.message)) return null;
    if (entry.type === 'custom' && entry.customType === BRANCH_TYPE) {
      const selection = BranchSelectionSchema.parse(entry.data);
      return selection.revertedMessageId === null ? null : selection;
    }
  }
  return null;
}

export function visible(message: NativeMessage): message is VisibleMessage {
  return message.role === 'assistant' || message.role === 'toolResult' || (message.role === 'user' && message.synthetic !== true);
}
