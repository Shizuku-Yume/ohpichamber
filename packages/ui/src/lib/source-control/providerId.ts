import { z } from 'zod';

const RESERVED_PROVIDER_IDS: ReadonlySet<string> = new Set(['guest', 'link', 'external', 'repository']);

export const sourceControlProviderIdSchema = z.string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .refine((id) => !RESERVED_PROVIDER_IDS.has(id), { message: 'Reserved provider id' });

export type SourceControlProviderId = z.output<typeof sourceControlProviderIdSchema>;
