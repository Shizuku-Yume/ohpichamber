import { powerSaveBlocker } from 'electron';

import { readSettingsRoot } from './early-startup.mjs';

/**
 * @param {import('./electron-types.d.ts').ElectronAppState} state
 * @param {boolean} enabled
 */
export const setDesktopKeepAwakeActive = (state, enabled) => {
  const currentId = state.keepAwakeBlockerId;
  const isActive = currentId !== null && powerSaveBlocker.isStarted(currentId);

  if (enabled) {
    if (!isActive) {
      state.keepAwakeBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    }
    return state.keepAwakeBlockerId !== null && powerSaveBlocker.isStarted(state.keepAwakeBlockerId);
  }

  if (isActive) {
    powerSaveBlocker.stop(currentId);
  }
  state.keepAwakeBlockerId = null;
  return false;
};

/** @param {import('./electron-types.d.ts').ElectronAppState} state */
export const readDesktopKeepAwakeStatus = (state) => {
  const enabled = readSettingsRoot().desktopKeepAwakeEnabled === true;
  const currentId = state.keepAwakeBlockerId;
  const active = currentId !== null && powerSaveBlocker.isStarted(currentId);
  return { supported: true, enabled, active };
};
