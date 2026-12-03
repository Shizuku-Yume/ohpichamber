import { z } from 'zod';
import { JudgmentRequestBodySchema, JudgmentResponseBodySchema } from '@ohpichamber/agent-contract';

/**
 * Private worker envelope for one typed judgment. The wire request and result
 * are the canonical contract shapes verbatim: the operation adds no identity
 * because a judgment is one stateless round trip the caller awaits in full.
 */
export const JudgmentOperationSchema = z.strictObject({
  type: z.literal('judgment.judge'),
  request: JudgmentRequestBodySchema,
});
export type JudgmentOperation = z.infer<typeof JudgmentOperationSchema>;

export const JudgmentResultSchema = z.strictObject({
  type: z.literal('judgment.result'),
  result: JudgmentResponseBodySchema,
});
export type JudgmentResult = z.infer<typeof JudgmentResultSchema>;
