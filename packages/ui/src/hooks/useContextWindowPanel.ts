import React from 'react';
import { startContextWindowPanel } from '@/lib/contextWindow/panel';

export const useContextWindowPanel = (): void => {
  React.useLayoutEffect(() => startContextWindowPanel(), []);
};
