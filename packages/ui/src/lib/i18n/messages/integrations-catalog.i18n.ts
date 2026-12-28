import { catalogSurfaceI18n } from './integrations-catalog-surface.i18n';
import { catalogEntryEnvI18n } from './integrations-catalog-entry-env.i18n';
import { catalogEntryCoreI18n } from './integrations-catalog-entry-core.i18n';
import { catalogEntryDescriptionsI18n } from './integrations-catalog-entry-descriptions.i18n';
import { catalogEntryDetailsI18n } from './integrations-catalog-entry-details.i18n';

/** Integrations catalog page: surface strings and one description per entry, merged into each locale's dictionary. */
export const integrationsCatalogI18n = {
  en: {
    ...catalogSurfaceI18n.en,
    ...catalogEntryEnvI18n.en,
    ...catalogEntryCoreI18n.en,
    ...catalogEntryDescriptionsI18n.en,
    ...catalogEntryDetailsI18n.en,
  },
  'zh-CN': {
    ...catalogSurfaceI18n['zh-CN'],
    ...catalogEntryEnvI18n['zh-CN'],
    ...catalogEntryCoreI18n['zh-CN'],
    ...catalogEntryDescriptionsI18n['zh-CN'],
    ...catalogEntryDetailsI18n['zh-CN'],
  },
} as const;
