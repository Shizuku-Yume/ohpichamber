declare global {
  interface Window {
    __OHPICHAMBER_DESKTOP__?: import('@/lib/desktopBridge').DesktopBridge;
    __OHPICHAMBER_DESKTOP_BOOT_OUTCOME__?: import('@/lib/desktopBoot').DesktopBootOutcome;
    __OHPICHAMBER_RUNTIME_APIS__?: import('@/lib/api/types').RuntimeAPIs;
    __ohpichamberRequestsInFlight__?: import('@/stores/utils/requestsInFlight').RequestsInFlightState;
    __ohpichamberStreamPerfState?: import('@/stores/utils/streamDebug').StreamPerfState;
    __ohpichamberStreamPerformance?: import('@/stores/utils/streamDebug').StreamPerformanceWindowApi;
    __ohpichamberSyncPerformance?: import('@/sync/performance-diagnostics').SyncPerformanceWindowApi;
    __ohpichamberSessionLoadPerformance?: import('@/sync/session-load-performance').SessionLoadPerformanceState;
    __zustand_config_store__?: import('zustand').UseBoundStore<import('zustand').StoreApi<import('@/stores/config/types').ConfigStore>>;
    __zustand_agents_store__?: import('zustand').UseBoundStore<import('zustand').StoreApi<import('@/stores/useAgentsStore').AgentsStore>>;
    __zustand_skills_store__?: import('zustand').UseBoundStore<import('zustand').StoreApi<import('@/stores/useSkillsStore').SkillsStore>>;
  }
}

export {};
