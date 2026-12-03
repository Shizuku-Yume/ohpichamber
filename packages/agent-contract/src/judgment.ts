import { z } from 'zod';
import { JsonValueSchema } from './primitives.ts';

/**
 * Wire shapes for OMP's typed judgments (`@oh-my-pi/pi-ai` `judgment/types`):
 * a request evaluates one JSON `state` against a map of named questions and the
 * judge answers every question under its id. `box` questions are deliberately
 * not carried: they require image inputs the internal judgment route never
 * accepts, and only native judgment backends answer them.
 */
export const JudgmentChoiceQuestionSchema = z.strictObject({
  type: z.literal('choice'),
  instructions: z.string().min(1),
  criteria: z.record(z.string().min(1), z.string().nullable()),
});
export type JudgmentChoiceQuestion = z.infer<typeof JudgmentChoiceQuestionSchema>;

export const JudgmentNoulQuestionSchema = z.strictObject({
  type: z.literal('noul'),
  instructions: z.string().min(1),
  criteria: z.strictObject({ true: z.string().optional(), false: z.string().optional() }).optional(),
});
export type JudgmentNoulQuestion = z.infer<typeof JudgmentNoulQuestionSchema>;

export const JudgmentScoreQuestionSchema = z.strictObject({
  type: z.literal('score'),
  instructions: z.string().min(1),
  criteria: z.array(z.string()).min(2),
});
export type JudgmentScoreQuestion = z.infer<typeof JudgmentScoreQuestionSchema>;

export const JudgmentQuestionSchema = z.discriminatedUnion('type', [
  JudgmentChoiceQuestionSchema,
  JudgmentNoulQuestionSchema,
  JudgmentScoreQuestionSchema,
]);
export type JudgmentQuestion = z.infer<typeof JudgmentQuestionSchema>;

export const JudgmentQuestionsSchema = z.record(z.string().min(1), JudgmentQuestionSchema);
export type JudgmentQuestions = z.infer<typeof JudgmentQuestionsSchema>;

/** Plain text, or a named-field object / array for multi-part context. */
export const JudgmentStateSchema = z.union([z.string(), z.record(z.string(), JsonValueSchema), z.array(JsonValueSchema)]);
export type JudgmentState = z.infer<typeof JudgmentStateSchema>;

export const JudgmentRequestBodySchema = z.strictObject({
  /** Why the judgment runs (`session-work`, …); labels ledger entries and telemetry spans. */
  purpose: z.string().min(1),
  state: JudgmentStateSchema,
  questions: JudgmentQuestionsSchema,
});
export type JudgmentRequestBody = z.infer<typeof JudgmentRequestBodySchema>;

export const JudgmentChoiceAnswerSchema = z.strictObject({
  type: z.literal('choice'),
  choice: z.string(),
  probabilities: z.record(z.string(), z.number()),
  confidence: z.number(),
});
export type JudgmentChoiceAnswer = z.infer<typeof JudgmentChoiceAnswerSchema>;

export const JudgmentNoulAnswerSchema = z.strictObject({
  type: z.literal('noul'),
  noul: z.number(),
});
export type JudgmentNoulAnswer = z.infer<typeof JudgmentNoulAnswerSchema>;

export const JudgmentScoreAnswerSchema = z.strictObject({
  type: z.literal('score'),
  score: z.number(),
  probabilities: z.record(z.string(), z.number()),
  confidence: z.number(),
});
export type JudgmentScoreAnswer = z.infer<typeof JudgmentScoreAnswerSchema>;

export const JudgmentAnswerSchema = z.discriminatedUnion('type', [
  JudgmentChoiceAnswerSchema,
  JudgmentNoulAnswerSchema,
  JudgmentScoreAnswerSchema,
]);
export type JudgmentAnswer = z.infer<typeof JudgmentAnswerSchema>;

export const JudgmentResponseBodySchema = z.strictObject({
  answers: z.record(z.string(), JudgmentAnswerSchema),
});
export type JudgmentResponseBody = z.infer<typeof JudgmentResponseBodySchema>;
