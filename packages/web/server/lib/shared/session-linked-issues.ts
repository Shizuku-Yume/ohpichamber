import { z } from 'zod';

const optionalText = z.union([z.string().min(1), z.undefined()]).catch(undefined);

const linkedIssueEntrySchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  url: z.string().min(1),
  provider: optionalText,
  identifier: optionalText,
  number: z.union([z.number(), z.undefined()]).catch(undefined),
}).loose();

export interface SessionLinkedIssueEntry {
  id: string;
  kind: string;
  url: string;
  provider?: string | undefined;
  identifier?: string | undefined;
  number?: number | undefined;
}

const metadataSchema = z.object({
  ohpichamber: z.object({
    linked_issues: z.array(z.unknown()).catch([]),
  }).loose(),
}).loose();

export const parseSessionLinkedIssueEntry = (value: unknown): SessionLinkedIssueEntry | null => {
  const parsed = linkedIssueEntrySchema.safeParse(value);
  if (!parsed.success) return null;
  const entry: SessionLinkedIssueEntry = { id: parsed.data.id, kind: parsed.data.kind, url: parsed.data.url };
  if (parsed.data.provider !== undefined) entry.provider = parsed.data.provider;
  if (parsed.data.identifier !== undefined) entry.identifier = parsed.data.identifier;
  if (parsed.data.number !== undefined) entry.number = parsed.data.number;
  return entry;
};

export const parseSessionLinkedIssueList = (metadata: unknown): unknown[] | null => {
  const parsed = metadataSchema.safeParse(metadata);
  return parsed.success ? parsed.data.ohpichamber.linked_issues : null;
};
