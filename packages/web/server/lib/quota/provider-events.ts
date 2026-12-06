import { z } from 'zod';

export interface QuotaProvidersChangedEvent {
  type: 'ohpichamber:quota-providers-changed';
  properties: z.infer<typeof quotaProvidersChangedPropertiesSchema>;
}

const QUOTA_PROVIDER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const quotaProvidersChangedPropertiesSchema = z.object({
  providerId: z.string().max(64).regex(QUOTA_PROVIDER_ID),
}).strict();

export const buildQuotaProvidersChangedEventForProvider = (providerId: string): QuotaProvidersChangedEvent | null => {
  const parsed = quotaProvidersChangedPropertiesSchema.safeParse({ providerId });
  if (!parsed.success) return null;
  return { type: 'ohpichamber:quota-providers-changed', properties: parsed.data };
};
