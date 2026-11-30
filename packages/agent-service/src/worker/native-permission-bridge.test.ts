import { expect, test } from 'bun:test';
import type { ClientBridgePermissionOption, ClientBridgePermissionToolCall } from '@oh-my-pi/pi-coding-agent/session/client-bridge';
import { NativePermissionBridge } from './native-permission-bridge.ts';
import type { NativePermissionChoice } from './interaction.ts';

const options: ClientBridgePermissionOption[] = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];
const toolCall: ClientBridgePermissionToolCall = {
  toolCallId: 'call-1', toolName: 'bash', title: 'bash', rawInput: { command: 'printf native' },
};

test('native bash policies allow or deny without a Host card', async () => {
  let requested = false;
  const bridge = new NativePermissionBridge(async () => { requested = true; return 'reject'; }, () => 'allow');
  const allowed = await bridge.clientBridge.requestPermission!(toolCall, options);
  expect(allowed).toEqual({ outcome: 'selected', optionId: 'once', kind: 'allow_once' });

  const deniedBridge = new NativePermissionBridge(async () => { requested = true; return 'once'; }, () => 'deny');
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
  });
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

test('allow_always answers the native always option', async () => {
  let requestedKey: string | undefined;
  const bridge = new NativePermissionBridge(async (_toolCall, _options, key) => {
    requestedKey = key;
    return 'always' satisfies NativePermissionChoice;
  });
  const outcome = await bridge.clientBridge.requestPermission!(toolCall, options);
  expect(requestedKey).toBe('bash');
  expect(outcome).toEqual({ outcome: 'selected', optionId: 'always', kind: 'allow_always' });
});

test('user steering signal aborts a pending native permission and resolves cancelled', async () => {
  const controller = new AbortController();
  let receivedSteeringSignal: AbortSignal | undefined;
  const bridge = new NativePermissionBridge(async (_toolCall, _options, _key, _signal, steeringSignal) => {
    receivedSteeringSignal = steeringSignal;
    const { promise, resolve } = Promise.withResolvers<NativePermissionChoice | undefined>();
    steeringSignal?.addEventListener('abort', () => resolve(undefined), { once: true });
    return promise;
  });
  const outcomePromise = bridge.clientBridge.requestPermission!(toolCall, options, undefined, controller.signal);
  expect(receivedSteeringSignal).toBe(controller.signal);
  controller.abort();
  const outcome = await outcomePromise;
  expect(outcome).toEqual({ outcome: 'cancelled' });
});

test('an already-aborted steering signal immediately resolves cancelled without calling request', async () => {
  let requested = false;
  const bridge = new NativePermissionBridge(async () => { requested = true; return 'once'; });
  const controller = new AbortController();
  controller.abort();
  const outcome = await bridge.clientBridge.requestPermission!(toolCall, options, undefined, controller.signal);
  expect(outcome).toEqual({ outcome: 'cancelled' });
  expect(requested).toBe(false);
});
