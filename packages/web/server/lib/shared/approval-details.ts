import { z } from 'zod';

const optionalText = z.union([z.string().min(1), z.undefined()]).catch(undefined);

const detailsSchema = z.object({
  command: optionalText,
  path: optionalText,
  reason: optionalText,
  options: z.array(z.unknown()).catch([]),
}).loose();

export type ApprovalDetailFields = z.infer<typeof detailsSchema>;

export const parseApprovalDetails = (details: unknown): ApprovalDetailFields | null => {
  const parsed = detailsSchema.safeParse(details);
  return parsed.success ? parsed.data : null;
};
