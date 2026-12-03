import React from 'react';

import { isGuestActive } from '@/lib/guests/capabilities';
import { useGuestsStore } from '@/lib/guests/store';

import { collectExtensionBlocks, type ExtensionBlocks } from './catalog';

export const useExtensionBlocks = (): ExtensionBlocks => {
  const guests = useGuestsStore((state) => state.guests);
  return React.useMemo(() => {
    return collectExtensionBlocks(guests.flatMap((guest) => (isGuestActive(guest)
      ? (guest.blocks ?? []).map((block) => ({ ...block, guestId: guest.id }))
      : [])));
  }, [guests]);
};
