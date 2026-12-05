export type DesktopWindowControlsPosition = 'left' | 'right';
export type DesktopWindowControlsSide = 'left' | 'right';
export type DesktopWindowControlAction = 'close' | 'minimize' | 'maximize';
export type DesktopWindowControlsStyle = 'classic' | 'traffic-lights';

export const DEFAULT_DESKTOP_WINDOW_CONTROLS_POSITION: DesktopWindowControlsPosition = 'right';

const getElectronPlatform = (): string | null => {
 if (typeof window === 'undefined') return null;
 const platform = window.__OHPICHAMBER_PLATFORM__;
 return typeof platform === 'string' ? platform : null;
};

export const usesFramelessElectronChrome = (): boolean => {
 if (typeof window === 'undefined') return false;
 const electron = window.__OHPICHAMBER_ELECTRON__;
 if (electron?.runtime !== 'electron') return false;
 const platform = getElectronPlatform();
 if (platform === 'linux') return electron.nativeFrame !== true;
 return platform === 'win32';
};

export const normalizeDesktopWindowControlsPosition = (
 value: unknown,
): DesktopWindowControlsPosition | undefined => {
 if (value === 'left' || value === 'right') {
  return value;
 }
 if (value === 'auto') {
  return DEFAULT_DESKTOP_WINDOW_CONTROLS_POSITION;
 }
 return undefined;
};

export const resolveDesktopWindowControlsSide = (
 preference: DesktopWindowControlsPosition | undefined,
): DesktopWindowControlsSide => {
 return preference === 'left' ? 'left' : DEFAULT_DESKTOP_WINDOW_CONTROLS_POSITION;
};

export const getDesktopWindowControlsOrder = (
 side: DesktopWindowControlsSide,
): DesktopWindowControlAction[] => {
 return side === 'left'
  ? ['close', 'minimize', 'maximize']
  : ['minimize', 'maximize', 'close'];
};
