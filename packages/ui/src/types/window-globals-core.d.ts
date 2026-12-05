declare global {
  interface Window {
    __OHPICHAMBER_ELECTRON__?: { runtime?: string; arch?: string; trayEnabled?: boolean; nativeFrame?: boolean };
    __OHPICHAMBER_PLATFORM__?: string;
    __OHPICHAMBER_HOME__?: string;
    __OHPICHAMBER_MACOS_MAJOR__?: number;
    __OHPICHAMBER_LOCAL_ORIGIN__?: string;
    __OHPICHAMBER_SSH_FORWARD_API_URL__?: string;
    __OHPICHAMBER_API_BASE_URL__?: string;
    __OHPICHAMBER_CLIENT_TOKEN__?: string;
    __OHPICHAMBER_RUNTIME_HEADERS__?: Record<string, string>;
    __OHPICHAMBER_RELAY_HOST_ID__?: string;
    __OHPICHAMBER_EXPLICIT_RUNTIME__?: boolean;
    __OHPICHAMBER_SAFE_START__?: boolean;
    __OHPICHAMBER_HARDWARE_KEYBOARD__?: boolean;
    __OHPICHAMBER_APNS_ENV__?: string;
    __OHPICHAMBER_PUSH_KEY__?: string;
    __OHPICHAMBER_CSP_NONCE__?: string;
    __OHPICHAMBER_STARTUP_TRACE__?: Array<{ t: number; name: string; data?: Record<string, unknown> }>;
    __OHPICHAMBER_STARTUP_TRACE_START__?: number;
    __OHPICHAMBER_STARTUP_TRACE_SUMMARY__?: () => Array<{ t: number; name: string; data?: Record<string, unknown> }>;
    __OHPICHAMBER_WIDGET_SNAPSHOT__?: () => string | null;
    __OHPICHAMBER_SET_PWA_INSTALL_NAME__?: (value: string) => string;
    __OHPICHAMBER_SET_PWA_ORIENTATION__?: (value: 'system' | 'portrait' | 'landscape') => 'system' | 'portrait' | 'landscape';
    __OHPICHAMBER_UPDATE_PWA_MANIFEST__?: () => void;
    __ohpichamberAppReady?: boolean;
    webkitAudioContext?: typeof AudioContext;
    Capacitor?: {
      getPlatform?: () => string;
      isNativePlatform?: () => boolean;
      registerPlugin?: <T = unknown>(name: string) => T;
      Plugins?: Record<string, unknown>;
    };
  }
}

export { };
