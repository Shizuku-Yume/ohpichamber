import React from 'react';

type PanelName = 'metadata' | 'switcher';

export const useHeaderPanels = (...resetKeys: readonly unknown[]) => {
  const [openPanel, setOpenPanel] = React.useState<PanelName | null>(null);
  const [previousResetKeys, setPreviousResetKeys] = React.useState(resetKeys);
  if (resetKeys.some((key, index) => !Object.is(key, previousResetKeys[index])) || resetKeys.length !== previousResetKeys.length) {
    setPreviousResetKeys(resetKeys);
    if (openPanel !== null) setOpenPanel(null);
  }
  const openNamed = React.useCallback((panel: PanelName) => setOpenPanel(panel), []);
  const closeNamed = React.useCallback((panel: PanelName) => {
    setOpenPanel((current) => (current === panel ? null : current));
  }, []);
  const closeAll = React.useCallback(() => setOpenPanel(null), []);
  const toggleNamed = React.useCallback((panel: PanelName) => {
    setOpenPanel((current) => (current === panel ? null : panel));
  }, []);
  return {
    metadataOpen: openPanel === 'metadata',
    switcherOpen: openPanel === 'switcher',
    openPanel: openNamed,
    closePanel: closeNamed,
    closeAll,
    togglePanel: toggleNamed,
  };
};
