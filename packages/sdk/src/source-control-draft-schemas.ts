import { z } from 'zod';

const text = z.string().min(1).max(1_024);
const optionalText = z.string().max(1_024).optional();
const positiveInteger = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const commitSha = z.string().regex(/^[0-9a-fA-F]{40}$/).transform((sha) => sha.toLowerCase());
const projectRef = z.object({ id: text, owner: text, name: text }).strict();
const stringUserId = z.string().min(1).max(256);
const forgeUserIdSchema = z.union([positiveInteger, stringUserId]);

const forgeUserSchema = z.object({
  id: forgeUserIdSchema,
  login: z.string().min(1).max(256),
  name: optionalText,
  email: optionalText,
  avatarUrl: z.string().max(2_048).optional(),
});

const referenceUrlSchema = z.string().min(1).max(2_048).refine(
  (value) => /^https?:\/\//i.test(value) && URL.canParse(value), { message: 'must be an http(s) URL' },
);

const reviewPersonSchema = z.object({
  login: z.string().min(1).max(256),
  avatarUrl: z.string().max(2_048).optional(),
});

const reviewPath = z.string().min(1).max(4_096);

const reviewDraftCommentSchema = z.object({
  id: text,
  path: reviewPath,
  side: z.enum(['old', 'new']),
  line: z.number().int().positive().nullable(),
  startLine: z.number().int().positive().nullable(),
  body: z.string().max(1_000_000),
  author: reviewPersonSchema.nullable(),
}).strict();

const reviewThreadCommentSchema = z.object({
  id: text,
  body: z.string().max(1_000_000),
  createdAt: z.string().max(64),
  url: z.string().max(2_048),
  author: reviewPersonSchema.nullable(),
}).strict();

const reviewThreadSchema = z.object({
  id: text,
  path: reviewPath,
  side: z.enum(['old', 'new']),
  line: z.number().int().positive().nullable(),
  startLine: z.number().int().positive().nullable(),
  resolved: z.boolean(),
  outdated: z.boolean().optional(),
  canReply: z.boolean(),
  canResolve: z.boolean(),
  comments: z.array(reviewThreadCommentSchema).max(1_000),
}).strict();

export const reviewStateSchema = z.object({
  connected: z.literal(true),
  viewerIsAuthor: z.boolean(),
  headSha: commitSha,
  draft: z.object({
    id: text,
    body: z.string().max(1_000_000),
    comments: z.array(reviewDraftCommentSchema).max(1_000),
  }).strict().nullable(),
  threads: z.array(reviewThreadSchema).max(1_000),
  truncated: z.boolean(),
}).strict();

export {
  commitSha, forgeUserSchema, optionalText,
  positiveInteger, projectRef, referenceUrlSchema, stringUserId, text,
};
