import type { PermissionMode } from './modes.js';

export interface HostPermissionRuntime {
  resolveSessionMode: (sessionId: string) => Promise<PermissionMode>;
}

let permissionRuntime: HostPermissionRuntime | null = null;

export function registerHostPermissionRuntime(runtime: HostPermissionRuntime | null | undefined): void {
  permissionRuntime = runtime ?? null;
}

export const resolveHostPermissionMode = async (sessionId: string): Promise<PermissionMode> => {
  try {
    return (await permissionRuntime?.resolveSessionMode(sessionId)) ?? 'ask';
  } catch {
    return 'ask';
  }
};
