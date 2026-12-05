export type DesktopClipboardBridge = {
 readSelection?: () => Promise<string>;
 writeSelection?: (text: string) => Promise<boolean>;
};

export type RelayDevTunnelData = ArrayBuffer | Uint8Array;
export type RelayDevTunnelMessage = { type: 'connect' | 'ready' | 'data' | 'close'; data?: RelayDevTunnelData };
export type RelayDevTunnelEvent = {
 connectionId: string;
 remotePort: number;
 spaceId: string | null;
 message: RelayDevTunnelMessage;
};

export type DesktopBridge = {
 pickThemeFile?: () => Promise<unknown>;
 clipboard?: DesktopClipboardBridge;
 invoke?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
 openDialog?: (options: Record<string, unknown>) => Promise<unknown>;
 grantFileAccess?: (path: string) => Promise<unknown>;
 openExternal?: (url: string) => Promise<unknown>;
 pathForFile?: (file: File) => string;
 listen?: (
  event: string,
  handler: (evt: { payload?: unknown }) => void,
 ) => Promise<() => void>;
 relayDevTunnelListen?: (handler: (event: RelayDevTunnelEvent) => void) => void;
 relayDevTunnelPost?: (connectionId: string, message: RelayDevTunnelMessage) => void;
};

export const getDesktopBridge = (): DesktopBridge | null => {
 if (typeof window === 'undefined') return null;
 return window.__OHPICHAMBER_DESKTOP__ ?? null;
};
