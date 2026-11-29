import { z } from 'zod';

const workSettingsSchema = z.object({
  sessionWorkEnabled: z.boolean().optional().catch(undefined),
  sessionWorkIncludesPinned: z.boolean().optional().catch(undefined),
}).loose();

export type WorkSettingsInput = Parameters<typeof workSettingsSchema.parse>[0];

export type WorkSettings = { enabled: boolean; pinnedInWork: boolean };

export const readWorkSettings = (settings: WorkSettingsInput): WorkSettings => {
  const record = workSettingsSchema.parse(settings ?? {});
  return {
    enabled: record.sessionWorkEnabled !== false,
    pinnedInWork: record.sessionWorkIncludesPinned === true,
  };
};
