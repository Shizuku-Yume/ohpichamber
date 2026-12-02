export const canDriveBrowserPage = (): boolean => (
  Boolean(globalThis.window?.__OHPICHAMBER_ELECTRON__)
);
