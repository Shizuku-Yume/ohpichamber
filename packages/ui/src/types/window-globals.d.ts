declare global {
  interface Window {
    __OHPICHAMBER_DESKTOP__?: import('@/lib/desktopBridge').DesktopBridge;
    __OHPICHAMBER_DESKTOP_BOOT_OUTCOME__?: import('@/lib/desktopBoot').DesktopBootOutcome;
    __OHPICHAMBER_RUNTIME_APIS__?: import('@/lib/api/types').RuntimeAPIs;
    __zustand_config_store__?: import('zustand').UseBoundStore<import('zustand').StoreApi<import('@/stores/config/types').ConfigStore>>;
  }
}

export {};
