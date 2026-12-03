import type { SettingsSearchItem } from './search';

export const SESSION_COST_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'sessions.cost-alerts',
    page: 'sessions',
    titleKey: 'settings.ohpichamber.sessionCost.field.enabled',
    descriptionKey: 'settings.ohpichamber.sessionCost.field.enabledInfo',
    keywords: ['cost', 'spend', 'budget', 'price', 'usd', 'dollars', 'threshold', 'limit', 'alert'],
  },
];
