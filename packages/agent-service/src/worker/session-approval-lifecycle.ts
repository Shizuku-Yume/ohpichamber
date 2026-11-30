import type { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { BashTool } from '@oh-my-pi/pi-coding-agent/tools/bash';
import { cfgBashPatterns } from '@oh-my-pi/pi-coding-agent/exec/settings';
import { cfgToolsApproval, cfgToolsApprovalMode, cfgToolsRestrictedFolders } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { NativePermissionBridge, resolveNativeBashPolicy } from './native-permission-bridge.ts';
import type { NativePermissionRequest } from './native-permission-bridge.ts';

export interface SessionApproval {
  bridge: NativePermissionBridge;
  bashPolicy: BashTool;
}

/**
 * The session's approval wiring, built as one unit: the BashTool every native
 * bash policy decision reads (the bridge resolution and the secret-command
 * gate alike), and the permission bridge whose closure resolves each bash
 * call against the live settings — a mode switch or a `bash.patterns` edit
 * applies to the very next call. Any effective change of the approval mode,
 * the bash patterns, the per-tool user policies or the restricted folders
 * invalidates the bridge's remembered allowances, so a tightening edit
 * governs immediately and a loosened one cannot ride a stale always answer.
 */
export function createSessionApproval(
  settings: Settings,
  cwd: string,
  sessionFiles: { getSessionFile: () => string | null; getCwd: () => string },
  request: NativePermissionRequest,
): SessionApproval {
  const bashPolicy = new BashTool({
    cwd, hasUI: true, settings,
    getSessionFile: sessionFiles.getSessionFile,
    // This factory does not override SDK spawns; retain its actual default policy context.
    getSessionSpawns: () => '*',
  });
  const bridge = new NativePermissionBridge(
    request,
    cwd,
    toolCall => resolveNativeBashPolicy(settings, bashPolicy, sessionFiles.getCwd(), toolCall),
  );
  settings.onEffectiveChange([cfgToolsApprovalMode, cfgBashPatterns, cfgToolsApproval, cfgToolsRestrictedFolders], () => {
    bridge.resetAllowances();
  });
  return { bridge, bashPolicy };
}
