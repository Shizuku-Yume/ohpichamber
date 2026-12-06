import React from 'react';

import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';
import { useQuotaStore } from '@/stores/useQuotaStore';

export const useQuotaProviderSync = (): void => {
  React.useEffect(() => subscribeOhpichamberEvents((event) => {
    if (event.type === 'event-stream-ready') void useQuotaStore.getState().refreshAfterCredentialChange();
    if (event.type !== 'quota-providers-changed') return;
    void useQuotaStore.getState().refreshProviderAfterChange(event.providerId);
  }), []);
};
