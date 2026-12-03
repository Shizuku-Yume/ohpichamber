import * as React from 'react';

export const RawToggleContext = React.createContext<React.ReactNode>(null);

/** Where a panel can open beside the chat: not on a phone, which shows one surface at a time. */
export const usePanelsAvailable = (isMobile: boolean): boolean => !isMobile;
