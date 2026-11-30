import { expect, test } from 'bun:test';
import type { ClientBridgePermissionOption, ClientBridgePermissionToolCall } from '@oh-my-pi/pi-coding-agent/session/client-bridge';
import { isRecord, stringProperty } from '@oh-my-pi/pi-utils';
import { NativePermissionBridge, type NativeBashPolicyResolution } from './native-permission-bridge.ts';
import type { NativePermissionChoice } from './interaction.ts';

const commandOf = (call: ClientBridgePermissionToolCall): string =>
  isRecord(call.rawInput) ? stringProperty(call.rawInput, 'command') ?? '' : '';

const sessionCwd = '/session/cwd';
const options: ClientBridgePermissionOption[] = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];
const toolCall: ClientBridgePermissionToolCall = {
  toolCallId: 'call-1', toolName: 'bash', title: 'bash', rawInput: { command: 'printf native' },
};
const promptPolicy: NativeBashPolicyResolution = { policy: 'prompt', override: false };

test('native bash policies allow or deny without a Host card', async () => {
  let requested = false;
  const bridge = new NativePermissionBridge(async () => { requested = true; return 'reject'; }, sessionCwd, () => ({ policy: 'allow', override: false }));
  const allowed = await bridge.clientBridge.requestPermission!(toolCall, options);
  expect(allowed).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });

  const deniedBridge = new NativePermissionBridge(async () => { requested = true; return 'once'; }, sessionCwd, () => ({ policy: 'deny', override: true }));
  const denied = await deniedBridge.clientBridge.requestPermission!(toolCall, options);
  expect(denied).toEqual({ outcome: 'selected', optionId: 'reject', kind: 'reject_once' });
  expect(requested).toBe(false);
});

test('non-bash gated tools get a one-shot Host card and never a session allowance', async () => {
  const requestedKeys: (string | undefined)[] = [];
  const choices: NativePermissionChoice[] = ['once', 'always', 'reject'];
  const bridge = new NativePermissionBridge(async (_toolCall, _options, key) => {
    requestedKeys.push(key);
    return choices.shift();
  }, sessionCwd);
  const editCall = { ...toolCall, toolName: 'edit', toolCallId: 'call-edit', rawInput: { path: 'a.ts', edits: [] } };
  const outcomes = [];
  for (let index = 0; index < 3; index++) {
    outcomes.push(await bridge.clientBridge.requestPermission!({ ...editCall, toolCallId: `call-edit-${index}` }, options));
  }
  expect(outcomes).toEqual([
    { outcome: 'selected', optionId: 'once', kind: 'allow_once' },
    { outcome: 'selected', optionId: 'once', kind: 'allow_once' },
    { outcome: 'selected', optionId: 'reject', kind: 'reject_once' },
  ]);
  expect(requestedKeys).toEqual([undefined, undefined, undefined]);
});

test('an always answer allows the exact command once and caches only that command', async () => {
  const requested: string[] = [];
  const bridge = new NativePermissionBridge(async (call, _options, key) => {
    requested.push(`${commandOf(call)}|${key ?? ''}`);
    return 'always' satisfies NativePermissionChoice;
  }, sessionCwd);
  // The native `allow_always` option would key OMP's cache on the tool name
  // alone, silently allowing every later bash call. The bridge never selects
  // it: always is answered with the one-shot native option.
  const first = await bridge.clientBridge.requestPermission!(toolCall, options);
  expect(first).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  expect(requested).toHaveLength(1);
  // A later identical call is allowed without another request to the user.
  let asked = 0;
  const caching = new NativePermissionBridge(async () => { asked += 1; return 'always' satisfies NativePermissionChoice; }, sessionCwd);
  await caching.clientBridge.requestPermission!(toolCall, options);
  const repeat = await caching.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-repeat' }, options);
  expect(repeat).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  expect(asked).toBe(1);
  // A different command prompts again: the allowance never covers it.
  const other = await caching.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-other', rawInput: { command: 'printf other' } }, options);
  expect(other).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  expect(asked).toBe(2);
});

test('an override-forced call is never cached: a verbatim repeat prompts again after always', async () => {
  let asked = 0;
  const critical: NativeBashPolicyResolution = { policy: 'prompt', override: true };
  const bridge = new NativePermissionBridge(async () => { asked += 1; return 'always' satisfies NativePermissionChoice; }, sessionCwd, () => critical);
  const criticalCall: ClientBridgePermissionToolCall = { toolCallId: 'call-critical', toolName: 'bash', title: 'bash', rawInput: { command: 'rm -rf /tmp/canary' } };
  const first = await bridge.clientBridge.requestPermission!(criticalCall, options);
  expect(first).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  expect(asked).toBe(1);
  // The always answer must not be remembered: OMP resolves override-forced
  // calls with `cacheable = false`, so the exact repeat raises a second card.
  const repeat = await bridge.clientBridge.requestPermission!({ ...criticalCall, toolCallId: 'call-critical-2' }, options);
  expect(repeat).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  expect(asked).toBe(2);
});

test('a deny or forced prompt outranks a cached allowance on the very next call', async () => {
  let asked = 0;
  let resolution: NativeBashPolicyResolution = promptPolicy;
  const bridge = new NativePermissionBridge(async () => { asked += 1; return 'always' satisfies NativePermissionChoice; }, sessionCwd, () => resolution);
  await bridge.clientBridge.requestPermission!(toolCall, options);
  const cached = await bridge.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-cached' }, options);
  expect(cached).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  expect(asked).toBe(1);
  // A later-added deny pattern wins over the cached answer: the call never reaches the user or the shell.
  resolution = { policy: 'deny', override: true };
  const denied = await bridge.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-denied' }, options);
  expect(denied).toEqual({ outcome: 'selected', optionId: 'reject', kind: 'reject_once' });
  expect(asked).toBe(1);
  // A prompt rule (or an approval-mode switch the resolution reflects) forces a fresh card.
  resolution = { policy: 'prompt', override: true };
  await bridge.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-prompted' }, options);
  expect(asked).toBe(2);
});

test('resetAllowances retires cached answers after a settings change', async () => {
  let asked = 0;
  const bridge = new NativePermissionBridge(async () => { asked += 1; return 'always' satisfies NativePermissionChoice; }, sessionCwd);
  await bridge.clientBridge.requestPermission!(toolCall, options);
  expect(asked).toBe(1);
  bridge.resetAllowances();
  await bridge.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-after-reset' }, options);
  expect(asked).toBe(2);
});

test('an always answer in flight during a settings change is dropped', async () => {
  const requests: string[] = [];
  const releasers: ((choice: NativePermissionChoice | undefined) => void)[] = [];
  const bridge = new NativePermissionBridge(async () => {
    const pending = Promise.withResolvers<NativePermissionChoice | undefined>();
    releasers.push(pending.resolve);
    requests.push('asked');
    return pending.promise;
  }, sessionCwd);
  const outcomePromise = bridge.clientBridge.requestPermission!(toolCall, options);
  // The configuration changes while the card waits: the allowance must never
  // outlive the configuration the user answered under.
  bridge.resetAllowances();
  releasers[0]!('always');
  const outcome = await outcomePromise;
  expect(outcome).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  // The repeat prompts again — the stale answer was never remembered — and
  // this second card's own always answer does stick.
  const repeatPromise = bridge.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-stale' }, options);
  expect(requests).toHaveLength(2);
  releasers[1]!('always');
  const repeat = await repeatPromise;
  expect(repeat).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });
  await bridge.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-stable' }, options);
  expect(requests).toHaveLength(2);
});

test('close retires every remembered answer', async () => {
  let asked = 0;
  const bridge = new NativePermissionBridge(async () => { asked += 1; return 'always' satisfies NativePermissionChoice; }, sessionCwd);
  await bridge.clientBridge.requestPermission!(toolCall, options);
  bridge.close();
  await bridge.clientBridge.requestPermission!({ ...toolCall, toolCallId: 'call-after-close' }, options);
  expect(asked).toBe(2);
});

test('the allowance key pins the working directory the command runs in', async () => {
  let asked = 0;
  const bridge = new NativePermissionBridge(async () => { asked += 1; return 'always' satisfies NativePermissionChoice; }, sessionCwd);
  const elsewhere: ClientBridgePermissionToolCall = { toolCallId: 'call-cwd', toolName: 'bash', title: 'bash', rawInput: { command: 'printf keyed', cwd: 'elsewhere' } };
  await bridge.clientBridge.requestPermission!(elsewhere, options);
  expect(asked).toBe(1);
  // Verbatim repeat in the same directory: cached.
  await bridge.clientBridge.requestPermission!({ ...elsewhere, toolCallId: 'call-cwd-2' }, options);
  expect(asked).toBe(1);
  // The same command text in the session's own directory is a different call.
  await bridge.clientBridge.requestPermission!({ toolCallId: 'call-cwd-3', toolName: 'bash', title: 'bash', rawInput: { command: 'printf keyed' } }, options);
  expect(asked).toBe(2);
  // And in another explicit directory it is different again, even when the
  // string resolves to the first directory only after normalization.
  await bridge.clientBridge.requestPermission!({ toolCallId: 'call-cwd-4', toolName: 'bash', title: 'bash', rawInput: { command: 'printf keyed', cwd: 'elsewhere/../elsewhere' } }, options);
  expect(asked).toBe(2);
});

test('the allowance set evicts the oldest entry beyond five hundred commands', async () => {
  const answered: string[] = [];
  const bridge = new NativePermissionBridge(async call => {
    answered.push(commandOf(call));
    return 'always' satisfies NativePermissionChoice;
  }, sessionCwd);
  for (let index = 0; index < 501; index++) {
    await bridge.clientBridge.requestPermission!({ toolCallId: `fill-${index}`, toolName: 'bash', title: 'bash', rawInput: { command: `printf fill-${index}` } }, options);
  }
  expect(answered).toHaveLength(501);
  // Entry 0 was evicted by entry 500: it prompts again instead of hitting the cache.
  await bridge.clientBridge.requestPermission!({ toolCallId: 'evicted', toolName: 'bash', title: 'bash', rawInput: { command: 'printf fill-0' } }, options);
  expect(answered).toHaveLength(502);
  // Re-answering the evicted entry inserted a 501st live key and evicted
  // fill-1 in turn — every eviction removes exactly the oldest live allowance.
  // fill-2, younger than both, survived and is still cached: no new request.
  await bridge.clientBridge.requestPermission!({ toolCallId: 'survivor-2', toolName: 'bash', title: 'bash', rawInput: { command: 'printf fill-2' } }, options);
  expect(answered).toHaveLength(502);
});

test('user steering signal aborts a pending native permission and resolves cancelled', async () => {
  const controller = new AbortController();
  let receivedSteeringSignal: AbortSignal | undefined;
  const bridge = new NativePermissionBridge(async (_toolCall, _options, _key, _signal, steeringSignal) => {
    receivedSteeringSignal = steeringSignal;
    const { promise, resolve } = Promise.withResolvers<NativePermissionChoice | undefined>();
    steeringSignal?.addEventListener('abort', () => resolve(undefined), { once: true });
    return promise;
  }, sessionCwd);
  const outcomePromise = bridge.clientBridge.requestPermission!(toolCall, options, undefined, controller.signal);
  expect(receivedSteeringSignal).toBe(controller.signal);
  controller.abort();
  const outcome = await outcomePromise;
  expect(outcome).toEqual({ outcome: 'cancelled' });
});

test('an already-aborted steering signal immediately resolves cancelled without calling request', async () => {
  let requested = false;
  const bridge = new NativePermissionBridge(async () => { requested = true; return 'once'; }, sessionCwd);
  const controller = new AbortController();
  controller.abort();
  const outcome = await bridge.clientBridge.requestPermission!(toolCall, options, undefined, controller.signal);
  expect(outcome).toEqual({ outcome: 'cancelled' });
  expect(requested).toBe(false);
});
