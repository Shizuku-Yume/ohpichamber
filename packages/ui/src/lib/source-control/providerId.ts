import { z } from 'zod';

export const SHARED_RESERVED_PROVIDER_IDS: readonly string[] = ['guest', 'link', 'external', 'repository'];

const RESERVED_PROVIDER_IDS: ReadonlySet<string> = new Set([...SHARED_RESERVED_PROVIDER_IDS, 'linear']);

export const sourceControlProviderIdSchema = z.string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/)
  .refine((id) => !RESERVED_PROVIDER_IDS.has(id), { message: 'Reserved provider id' });

export type SourceControlProviderId = z.output<typeof sourceControlProviderIdSchema>;
