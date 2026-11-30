import { approvalRestrictions, resolveApproval, resolveApprovalFromContext } from '@oh-my-pi/pi-coding-agent/tools/approval';
import type { BashTool } from '@oh-my-pi/pi-coding-agent/tools/bash';
import type { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { cfgToolsApprovalMode } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { getPermissionIntent } from '@oh-my-pi/pi-coding-agent/session/acp-permission-gate';
import { isRecord, stringProperty } from '@oh-my-pi/pi-utils';
import type {
  ClientBridge,
  ClientBridgePermissionOption,
  ClientBridgePermissionOutcome,
  ClientBridgePermissionToolCall,
} from '@oh-my-pi/pi-coding-agent/session/client-bridge';
import { resolveToCwd } from '@oh-my-pi/pi-coding-agent/tools/path-utils';
import type { NativePermissionChoice } from './interaction.ts';

export type NativePermissionRequest = (
  toolCall: ClientBridgePermissionToolCall,
  options: ClientBridgePermissionOption[],
  sessionRuleKey: string | undefined,
  signal?: AbortSignal,
  steeringSignal?: AbortSignal,
) => Promise<NativePermissionChoice | undefined>;

export interface NativeBashPolicyResolution {
  policy: 'allow' | 'deny' | 'prompt';
  override: boolean;
}

/**
 * Resolves a bash call exactly as the SDK's own gate would for this session:
 * the BashTool pattern policies, the live approval mode, the per-tool user
 * policies and the restricted folders. The one fork divergence is the
 * unconfigured yolo downgrade — OMP's schema default is `yolo`, and only a
 * yolo the user configured themselves may resolve as one; anything else
 * resolves at `always-ask` so the SDK default never silently grants exec.
 */
export function resolveNativeBashPolicy(
  settings: Settings,
  bashPolicy: BashTool,
  cwd: string,
  toolCall: ClientBridgePermissionToolCall,
): NativeBashPolicyResolution {
  try {
    const { approvalMode, userPolicies } = resolveApprovalFromContext({ settings });
    const explicitAutoApprove = cfgToolsApprovalMode.isConfigured(settings) && approvalMode === 'yolo';
    const mode = approvalMode === 'yolo' && !explicitAutoApprove ? 'always-ask' : approvalMode;
    const restrictions = approvalRestrictions(settings, cwd);
    const resolved = resolveApproval(bashPolicy, toolCall.rawInput, mode, userPolicies, undefined, restrictions);
    return { policy: resolved.policy, override: resolved.override };
  } catch { return { policy: 'prompt', override: false }; }
}

const ALLOWANCE_LIMIT = 500;

export class NativePermissionBridge {
  private readonly alwaysAllowedCommands = new Map<string, undefined>();
  private allowanceEpoch = 0;

  constructor(
    private readonly request: NativePermissionRequest,
    private readonly sessionCwd: string,
    private readonly nativeBashPolicy: (toolCall: ClientBridgePermissionToolCall) => NativeBashPolicyResolution = () => ({ policy: 'prompt', override: false }),
  ) { }

  get clientBridge(): ClientBridge {
    return {
      capabilities: { requestPermission: true },
      requestPermission: (toolCall, options, signal, steeringSignal) =>
        this.requestPermission(toolCall, options, signal, steeringSignal),
    };
  }

  resetAllowances(): void {
    this.allowanceEpoch += 1;
    this.alwaysAllowedCommands.clear();
  }

  close(): void {
    this.alwaysAllowedCommands.clear();
  }

  private allowanceKey(toolCall: ClientBridgePermissionToolCall): string | undefined {
    const input = toolCall.rawInput;
    if (!isRecord(input)) return undefined;
    const command = stringProperty(input, 'command');
    if (command === undefined || command.length === 0) return undefined;
    let cwd: string | null = null;
    const requested = stringProperty(input, 'cwd');
    if (requested !== undefined && requested.trim().length > 0) {
      try {
        cwd = resolveToCwd(requested, this.sessionCwd);
      } catch {
        cwd = `url:${requested}`;
      }
    }
    return JSON.stringify([command, cwd]);
  }

  private rememberAllowance(key: string): void {
    if (this.alwaysAllowedCommands.has(key)) this.alwaysAllowedCommands.delete(key);
    this.alwaysAllowedCommands.set(key, undefined);
    while (this.alwaysAllowedCommands.size > ALLOWANCE_LIMIT) {
      const oldest = this.alwaysAllowedCommands.keys().next();
      if (oldest.done) break;
      this.alwaysAllowedCommands.delete(oldest.value);
    }
  }

  private async requestPermission(
    toolCall: ClientBridgePermissionToolCall,
    options: ClientBridgePermissionOption[],
    signal?: AbortSignal,
    steeringSignal?: AbortSignal,
  ): Promise<ClientBridgePermissionOutcome> {
    if (signal?.aborted || steeringSignal?.aborted) return { outcome: 'cancelled' };
    const option = (kind: ClientBridgePermissionOption['kind']) => options.find(candidate => candidate.kind === kind);
    const allowOnce = option('allow_once');
    const rejectOnce = option('reject_once');
    if (!allowOnce || !rejectOnce) return { outcome: 'cancelled' };
    if (toolCall.toolName !== 'bash') {
      const choice = await this.request(toolCall, options, undefined, signal, steeringSignal);
      if (choice === 'once' || choice === 'always') return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
      if (choice === 'reject') return { outcome: 'selected', optionId: rejectOnce.optionId, kind: rejectOnce.kind };
      return { outcome: 'cancelled' };
    }
    const key = this.allowanceKey(toolCall);
    const policy = this.nativeBashPolicy(toolCall);
    if (policy.policy === 'deny') return { outcome: 'selected', optionId: rejectOnce.optionId, kind: rejectOnce.kind };
    const cacheable = !policy.override;
    const epoch = this.allowanceEpoch;
    if (cacheable && key !== undefined && this.alwaysAllowedCommands.has(key)) {
      return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
    }
    if (policy.policy === 'allow') return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
    const permissionKey = getPermissionIntent(toolCall.toolName, toolCall.rawInput)?.cacheKey;
    const choice = await this.request(toolCall, options, permissionKey, signal, steeringSignal);
    if (choice === 'always') {
      if (cacheable && key !== undefined && epoch === this.allowanceEpoch) this.rememberAllowance(key);
      return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
    }
    if (choice === 'once') return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
    if (choice === 'reject') return { outcome: 'selected', optionId: rejectOnce.optionId, kind: rejectOnce.kind };
    return { outcome: 'cancelled' };
  }
}
