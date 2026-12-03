
import React from 'react';

import { loadGuestCatalog, reloadGuestCatalog } from '@/lib/guests/load-catalog';
import { subscribeOhpichamberEvents } from '@/lib/ohpichamberEvents';

export const useGuestCatalogSync = (): void => {
  React.useEffect(() => subscribeOhpichamberEvents((event) => {
    if (event.type === 'guests-changed') void reloadGuestCatalog();
    else if (event.type === 'event-stream-ready') void loadGuestCatalog();
  }), []);
};
