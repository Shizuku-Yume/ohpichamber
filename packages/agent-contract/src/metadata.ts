import { z } from 'zod';
import { CounterSchema, EntityIdSchema, JsonValueSchema, TimestampSchema } from './primitives.ts';

const countSchema = z.number().int().nonnegative();
const goalFields = {
  id: EntityIdSchema.optional(), objective: z.string().optional(), objectiveFile: z.boolean().optional(),
  status: z.enum(['active', 'paused', 'blocked', 'budgetLimited', 'complete']).optional(),
  tokenBudget: z.number().int().positive().nullable().optional(),
  tokensUsed: countSchema.optional(), tokensBaseline: countSchema.optional(), tokensCommitted: countSchema.optional(),
  turnsUsed: countSchema.optional(), blockedStreak: countSchema.optional(), auditFailStreak: countSchema.optional(),
  note: z.string().optional(), statusReason: z.string().optional(),
  lastAccountedMessageID: z.string().optional(), createdAt: TimestampSchema.optional(), updatedAt: TimestampSchema.optional(),
};
const goalSchema = z.object(goalFields);
const assistFields = {
  recap: z.string(), suggestion: z.string(), forMessageID: EntityIdSchema, generatedAt: TimestampSchema,
};
const assistSchema = z.strictObject(assistFields);
const contextMessageSchema = z.strictObject({ id: EntityIdSchema, createdAt: TimestampSchema, role: z.enum(['user', 'assistant']) });
const pinsFields = { notes: z.array(EntityIdSchema).optional(), plans: z.array(EntityIdSchema).optional() };
const pinsSchema = z.strictObject(pinsFields);
const workFields = {
  state: z.enum(['open', 'done']).optional(), openedAt: TimestampSchema.optional(), openedBy: z.enum(['jev', 'user']).optional(),
  doneAt: TimestampSchema.nullable().optional(), suggestDoneAt: TimestampSchema.nullable().optional(),
};
const workSchema = z.strictObject(workFields);
const reviewOfferFields = { at: TimestampSchema };
const reviewOfferSchema = z.strictObject(reviewOfferFields);
// A pin is OhPiChamber workbench state, not an agent runtime fact: the Host
// keeps it so every device sees the same sidebar. `at` is when it was pinned.
const pinnedFields = { at: TimestampSchema, list: z.string().min(1).max(64).optional() };
const pinnedSchema = z.strictObject(pinnedFields);
// Unread marks and the last finished turn's length live beside each other.
// `lastIdleAt` is when a turn last ended; `viewedAt` is the newest ending a
// viewer acknowledged, and only a stamp older than `lastIdleAt` leaves the
// session unread. `lastTurnOutcome` says how that turn ended.
const workbenchOutcomeSchema = z.enum(['completed', 'failed', 'cancelled']);
const workbenchFields = {
  lastIdleAt: TimestampSchema.optional(), viewedAt: TimestampSchema.optional(),
  lastTurnOutcome: workbenchOutcomeSchema.optional(),
};
const workbenchSchema = z.strictObject(workbenchFields);
const turnFields = { endedAt: TimestampSchema, durationMs: z.number().finite().nonnegative() };
const turnSchema = z.strictObject(turnFields);
// One answer to a UI block of a reply: the block is found again by the message
// it sat in and its own key, so a reload shows the choices the user made.
const uiBlockAnswerFields = {
  messageId: EntityIdSchema, block: z.string().min(1),
  answer: z.strictObject({
    picks: z.array(z.object({
      button: z.string().optional(), value: z.string().optional(), note: z.string().optional(),
    })),
    values: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
    skipped: z.array(z.string()),
  }),
  answeredAt: TimestampSchema,
};
const uiBlockAnswersSchema = z.record(z.string(), z.strictObject(uiBlockAnswerFields));
const linkedItemFields = { id: EntityIdSchema, title: z.string(), url: z.string(), linkedAt: TimestampSchema };
const linkedAuthorFields = { author: z.string().optional(), authorAvatarUrl: z.string().optional() };
const linkedIssueSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...linkedItemFields, ...linkedAuthorFields, kind: z.literal('issue'), number: z.number().int().positive() }),
  z.strictObject({ ...linkedItemFields, ...linkedAuthorFields, kind: z.literal('pull'), number: z.number().int().positive() }),
  z.strictObject({
    ...linkedItemFields, kind: z.literal('guest'), providerId: EntityIdSchema, identifier: EntityIdSchema,
    thread: z.enum(['issue', 'pull']).optional(), author: z.string().optional(), head: z.string().optional(),
    base: z.string().optional(), data: JsonValueSchema.optional(),
  }),
  z.strictObject({ ...linkedItemFields, kind: z.literal('external'), thread: z.enum(['issue', 'change']), identifier: EntityIdSchema }),
]);
const multirunSchema = z.strictObject({
  version: z.literal(1), sessionID: EntityIdSchema.nullable().optional(),
  group: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('id'), id: z.uuid() }),
    z.strictObject({
      kind: z.literal('legacy'), scope: EntityIdSchema.refine(
        (scope) => !scope.startsWith('/') && !scope.startsWith('\\') && !/^[A-Za-z]:/.test(scope),
        { message: 'Legacy multi-run scope must be an opaque public identity' },
      )
    }),
  ]),
  groupSlug: EntityIdSchema, runGroup: z.string().regex(/^g[1-9]\d*$/).optional(),
  providerID: EntityIdSchema, modelID: EntityIdSchema, index: z.number().int().positive().optional(),
  role: z.enum(['run', 'fusion']), title: z.string().min(1).max(200).optional(),
  autoFusion: z.strictObject({
    providerID: EntityIdSchema, modelID: EntityIdSchema, variant: EntityIdSchema.optional(),
    agent: EntityIdSchema.optional(), launcherId: EntityIdSchema,
  }).optional(),
}).refine((membership) => membership.group.kind !== 'legacy' || membership.role === 'fusion', {
  message: 'Legacy multi-run membership is fusion-only', path: ['role'],
});
const operationalSchema = z.strictObject({
  goal: goalSchema.optional(), assist: assistSchema.optional(),
  knowledge_context_delivered: z.string().optional(), context_obligatory_last_compaction_message_id: EntityIdSchema.optional(),
  project_context_pins: pinsSchema.optional(), context_obligatory_messages: z.array(contextMessageSchema).optional(),
  linked_issues: z.array(linkedIssueSchema).optional(), work: workSchema.optional(), reviewOffer: reviewOfferSchema.optional(),
  pinned: pinnedSchema.optional(), workbench: workbenchSchema.optional(), turn: turnSchema.optional(),
  reviewSessionID: EntityIdSchema.optional(), kind: z.literal('review').optional(), originalSessionID: EntityIdSchema.optional(), multirun: multirunSchema.optional(),
  uiBlockAnswers: uiBlockAnswersSchema.optional(),
});
export const SessionMetadataSchema = z.strictObject({
  folder: z.string().optional(), isPinned: z.boolean().optional(),
  color: z.string().optional(), icon: z.string().optional(), notes: z.string().optional(), ohpichamber: operationalSchema.optional(),
});
export type SessionMetadata = z.infer<typeof SessionMetadataSchema>;
const linkedIssueReadEntries = (entries: unknown[]): z.infer<typeof linkedIssueSchema>[] => entries.flatMap((entry) => {
  const parsed = linkedIssueSchema.safeParse(entry);
  return parsed.success ? [parsed.data] : [];
});

// Persisted metadata outlives the build that wrote it: reads project stored
// JSON into the strict wire shape, dropping linked entries of kinds no build
// can serve anymore and namespace keys the contract does not know, instead of
// failing the whole session read. The stored document is never rewritten by
// this projection; writes re-validate against the strict schema.
export const projectSessionMetadataForRead = (value: unknown): SessionMetadata => {
  const input = z.record(z.string(), z.unknown()).safeParse(value);
  if (!input.success) return {};
  const source = input.data;
  const result: Record<string, unknown> = {};
  const presentationKeys = { folder: z.string(), isPinned: z.boolean(), color: z.string(), icon: z.string(), notes: z.string() } as const;
  for (const [key, schema] of Object.entries(presentationKeys)) {
    if (source[key] !== undefined && schema.safeParse(source[key]).success) result[key] = source[key];
  }
  const namespace = z.record(z.string(), z.unknown()).safeParse(source.ohpichamber);
  if (namespace.success) {
    const operational: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(namespace.data)) {
      if (!Object.hasOwn(operationalSchema.shape, key)) continue;
      if (key === 'linked_issues') {
        operational[key] = linkedIssueReadEntries(Array.isArray(entry) ? entry : []);
        continue;
      }
      const fieldSchema = operationalSchema.shape[key as keyof typeof operationalSchema.shape];
      if (!(fieldSchema instanceof z.ZodType)) continue;
      if (fieldSchema.safeParse(entry).success) operational[key] = entry;
    }
    result.ohpichamber = operational;
  }
  return SessionMetadataSchema.parse(result);
};


export const SessionMetadataStateSchema = z.strictObject({
  sessionId: EntityIdSchema, revision: CounterSchema, metadata: SessionMetadataSchema.nullable(),
}).refine((state) => (state.metadata === null) === (state.revision === '0'), {
  message: 'Confirmed missing metadata has null data and revision 0', path: ['metadata'],
});
export type SessionMetadataState = z.infer<typeof SessionMetadataStateSchema>;
export const SessionMetadataPatchSchema = z.strictObject({
  expectedRevision: CounterSchema.optional(),
  changes: z.strictObject({
    folder: z.string().nullable().optional(), isPinned: z.boolean().nullable().optional(),
    color: z.string().nullable().optional(), icon: z.string().nullable().optional(), notes: z.string().nullable().optional(),
    ohpichamber: z.strictObject({
      goal: z.strictObject({
        id: goalFields.id.nullable(), objective: goalFields.objective.nullable(), objectiveFile: goalFields.objectiveFile.nullable(),
        status: goalFields.status.nullable(), tokenBudget: goalFields.tokenBudget,
        tokensUsed: goalFields.tokensUsed.nullable(), tokensBaseline: goalFields.tokensBaseline.nullable(),
        tokensCommitted: goalFields.tokensCommitted.nullable(), turnsUsed: goalFields.turnsUsed.nullable(),
        blockedStreak: goalFields.blockedStreak.nullable(), auditFailStreak: goalFields.auditFailStreak.nullable(),
        note: goalFields.note.nullable(), statusReason: goalFields.statusReason.nullable(),
        lastAccountedMessageID: goalFields.lastAccountedMessageID.nullable(),
        createdAt: goalFields.createdAt.nullable(), updatedAt: goalFields.updatedAt.nullable(),
      }).nullable().optional(),
      assist: z.strictObject({
        recap: assistFields.recap.nullable().optional(), suggestion: assistFields.suggestion.nullable().optional(),
        forMessageID: assistFields.forMessageID.nullable().optional(), generatedAt: assistFields.generatedAt.nullable().optional(),
      }).nullable().optional(),
      knowledge_context_delivered: z.string().nullable().optional(),
      context_obligatory_last_compaction_message_id: EntityIdSchema.nullable().optional(),
      project_context_pins: z.strictObject({ notes: pinsFields.notes.nullable(), plans: pinsFields.plans.nullable() }).nullable().optional(),
      context_obligatory_messages: z.array(contextMessageSchema).nullable().optional(),
      linked_issues: z.array(linkedIssueSchema).nullable().optional(),
      work: workSchema.extend({
        state: workFields.state.nullable(), openedAt: workFields.openedAt.nullable(), openedBy: workFields.openedBy.nullable(),
      }).nullable().optional(),
      reviewOffer: z.strictObject({ at: reviewOfferFields.at.nullable().optional() }).nullable().optional(),
      // Only the stamp is replaceable, so a pin is set or removed whole.
      pinned: pinnedSchema.nullable().optional(),
      // A view watermark is advanced one field at a time; the whole object
      // can also be deleted.
      workbench: z.strictObject({
        lastIdleAt: workbenchFields.lastIdleAt.nullable(),
        viewedAt: workbenchFields.viewedAt.nullable(),
        lastTurnOutcome: workbenchFields.lastTurnOutcome.nullable(),
      }).nullable().optional(),
      turn: turnSchema.nullable().optional(),
      reviewSessionID: EntityIdSchema.nullable().optional(), kind: z.literal('review').nullable().optional(),
      originalSessionID: EntityIdSchema.nullable().optional(), multirun: multirunSchema.nullable().optional(),
      uiBlockAnswers: uiBlockAnswersSchema.nullable().optional(),
    }).nullable().optional(),
  })
});
export type SessionMetadataPatch = z.infer<typeof SessionMetadataPatchSchema>;
