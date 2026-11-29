import { z } from 'zod';

const settingsChangedSchema = z.object({
  source: z.enum(['settings', 'preferences']),
  changedKeys: z.array(z.string().min(1).max(128)).min(1),
});

type AppearanceChangedEvent =
  | { type: 'themes-changed' }
  | ({ type: 'settings-files-changed' } & z.infer<typeof settingsChangedSchema>);

export const parseAppearanceChangedEvent = (envelope: { type: string; properties: unknown }): AppearanceChangedEvent | null => {
  if (envelope.type === 'openchamber:themes-changed') return { type: 'themes-changed' };
  if (envelope.type !== 'openchamber:settings-changed') return null;
  const parsed = settingsChangedSchema.safeParse(envelope.properties);
  return parsed.success ? { type: 'settings-files-changed', ...parsed.data } : null;
};
