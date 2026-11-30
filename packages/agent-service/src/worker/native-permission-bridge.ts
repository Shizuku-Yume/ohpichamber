import { getPermissionIntent } from '@oh-my-pi/pi-coding-agent/session/acp-permission-gate';
import type {
  ClientBridge,
  ClientBridgePermissionOption,
  ClientBridgePermissionOutcome,
  ClientBridgePermissionToolCall,
} from '@oh-my-pi/pi-coding-agent/session/client-bridge';
import type { NativePermissionChoice } from './interaction.ts';

export type NativePermissionRequest = (
  toolCall: ClientBridgePermissionToolCall,
  options: ClientBridgePermissionOption[],
  sessionRuleKey: string | undefined,
  signal?: AbortSignal,
  steeringSignal?: AbortSignal,
) => Promise<NativePermissionChoice | undefined>;

export type NativeBashPolicy = 'allow' | 'deny' | 'prompt';

export class NativePermissionBridge {
  constructor(
    private readonly request: NativePermissionRequest,
    private readonly nativeBashPolicy: (toolCall: ClientBridgePermissionToolCall) => NativeBashPolicy = () => 'prompt',
  ) { }

  get clientBridge(): ClientBridge {
    return {
      capabilities: { requestPermission: true },
      requestPermission: (toolCall, options, signal, steeringSignal) =>
        this.requestPermission(toolCall, options, signal, steeringSignal),
    };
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
    const allowAlways = option('allow_always');
    const rejectOnce = option('reject_once');
    if (!allowOnce || !rejectOnce) return { outcome: 'cancelled' };
    // OMP's bridge protocol is session-wide, but only bash has a native
    // allow_always rule. The ACP gate also wraps destructive edit/delete/move
    // calls and its approved arguments suppress the ordinary Approve/Deny
    // wrapper prompt, so every other gated tool still needs one Host card
    // here. That card is one-shot: no session rule is ever cached for it.
    if (toolCall.toolName !== 'bash') {
      const choice = await this.request(toolCall, options, undefined, signal, steeringSignal);
      if (choice === 'once' || choice === 'always') return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
      if (choice === 'reject') return { outcome: 'selected', optionId: rejectOnce.optionId, kind: rejectOnce.kind };
      return { outcome: 'cancelled' };
    }
    const key = getPermissionIntent(toolCall.toolName, toolCall.rawInput)?.cacheKey;
    const policy = this.nativeBashPolicy(toolCall);
    if (policy === 'allow') return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
    if (policy === 'deny') return { outcome: 'selected', optionId: rejectOnce.optionId, kind: rejectOnce.kind };
    const choice = await this.request(toolCall, options, key, signal, steeringSignal);
    if (choice === 'always' && allowAlways) return { outcome: 'selected', optionId: allowAlways.optionId, kind: allowAlways.kind };
    if (choice === 'once') return { outcome: 'selected', optionId: allowOnce.optionId, kind: allowOnce.kind };
    if (choice === 'reject') return { outcome: 'selected', optionId: rejectOnce.optionId, kind: rejectOnce.kind };
    return { outcome: 'cancelled' };
  }
}
