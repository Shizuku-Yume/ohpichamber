import { z } from 'zod';

const QUOTA_PROVIDER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const quotaProvidersChangedPropertiesSchema = z.object({
  providerId: z.string().max(64).regex(QUOTA_PROVIDER_ID),
}).strict();

