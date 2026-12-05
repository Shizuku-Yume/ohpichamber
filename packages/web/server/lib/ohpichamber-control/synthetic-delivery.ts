import { z } from 'zod';
import { createHash } from 'node:crypto';

import { controlErrorFields } from './error.js';
import type { PromptRequest } from '@ohpichamber/agent-contract';
import type { createOhPiChamberSessionService } from '../ohpichamber-sessions/canonical-session-service.js';
import type { SyntheticMessage } from '../workflows/contracts.js';

const KEEP_SESSION_MODEL: PromptRequest['options'] = { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null };
const runActiveRefusalSchema = z.object({ code: z.literal('RUN_ACTIVE') });

export interface SyntheticDeliveryOptions {
  sessionService: Pick<ReturnType<typeof createOhPiChamberSessionService>, 'send' | 'steer'>;
}

export const createSyntheticDelivery = ({ sessionService }: SyntheticDeliveryOptions) => async (sessionId: string, message: SyntheticMessage) => {
  if (message.resume !== true) return;
  const request: PromptRequest = {
    input: { text: '', attachments: [], context: [{ kind: 'synthetic', text: message.text }] },
    options: KEEP_SESSION_MODEL,
  };
  try {
    try {
      await sessionService.send(sessionId, request, message.id);
    } catch (error) {
      if (!runActiveRefusalSchema.safeParse(error).success) throw error;
      const commandId = createHash('sha256').update(`synthetic-steer:${message.id}`).digest('hex');
      await sessionService.steer(sessionId, { request }, commandId);
    }
  } catch (error) {
    const fields = controlErrorFields(error);
    if (fields && fields.status === undefined) fields.status = fields.statusCode;
    throw error;
  }
};
