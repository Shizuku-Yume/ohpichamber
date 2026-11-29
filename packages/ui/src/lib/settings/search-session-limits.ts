import type { SettingsSearchItem } from './search';

export const SESSION_COST_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'sessions.cost-alerts',
    page: 'sessions',
    titleKey: 'settings.openchamber.sessionCost.field.enabled',
    descriptionKey: 'settings.openchamber.sessionCost.field.enabledInfo',
    keywords: ['cost', 'spend', 'budget', 'price', 'usd', 'dollars', 'threshold', 'limit', 'alert'],
  },
];
