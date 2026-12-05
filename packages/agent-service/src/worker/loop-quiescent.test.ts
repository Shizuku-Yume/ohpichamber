import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import type { NoticePart } from '@ohpichamber/agent-contract';
import type { ProjectionInput } from '../projection/protocol.ts';
import { WorkerLoopController } from './loop.ts';

// The controller's quiescent contract: once a loop ends — by iteration budget,
// duration budget, condition verdict, `/loop` toggle-off, `loop.stop`, or a
// failed iteration prompt — the armed configuration (`condition`, `durationMs`,
// `startedAtMs`) must be cleared with it. These reads go through the private
// runtime because nothing else observes them: `state()` only exports the
// public LoopState while the loop is active, so a controller that stays armed
// after ending is invisible to every consumer. The lint-sanctioned SAFETY
// assertion is the narrowest seam that pins the invariant.
type LoopFailedNotice = Extract<NoticePart, { noticeType: 'loop_failed' }>;

type LoopInternals = {
  condition?: { command: string; until: boolean };
  durationMs?: number;
  startedAtMs?: number;
  generation: number;
};

function internals(controller: WorkerLoopController): LoopInternals {
  // SAFETY: `private` is compile-time-only in TypeScript; at runtime the field
  // is a plain own property. The test pins the quiescent-state contract of
  // exactly this object shape, so reading it here tests the invariant rather
  // than incidental structure.
  const widened: WorkerLoopController & { runtime: LoopInternals } = controller as WorkerLoopController & { runtime: LoopInternals };
  return widened.runtime;
}

type Harness = {
  controller: WorkerLoopController;
  events: ProjectionInput[];
  prompts: { resolve: (value: boolean) => void; reject: (cause: unknown) => void }[];
  notices: { notice: LoopFailedNotice; timestamp: number }[];
};

function harness(): Harness {
  const events: ProjectionInput[] = [];
  const prompts: Harness['prompts'] = [];
  const notices: Harness['notices'] = [];
  const controller = new WorkerLoopController({
    emit: inputs => { events.push(...inputs); },
    closed: () => false,
    cwd: () => '/tmp',
    sessionId: () => 'loop-quiescent-test',
    prompt: () => {
      const { promise, resolve, reject } = Promise.withResolvers<boolean>();
      prompts.push({ resolve, reject });
      return promise;
    },
    publishNotice: (notice, timestamp) => { notices.push({ notice, timestamp }); },
    sanitizeProviderError: text => text,
  });
  return { controller, events, prompts, notices };
}

// Fake timers make the controller's iteration-prompt scheduling deterministic:
// `setSystemTime` pins the clock `applyCommand` reads into `startedAtMs`, and
// `advanceTimersByTime` fires scheduled prompts synchronously, so no test ever
// waits on the wall clock.
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(1_000_000);
});
afterEach(() => {
  jest.useRealTimers();
});

async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}

function fireIterationPrompts(h: Harness, count: number): void {
  for (let index = 0; index < count; index += 1) jest.advanceTimersByTime(50);
  if (h.prompts.length === 0) throw new Error('expected a scheduled iteration prompt');
}

function expectQuiescent(controller: WorkerLoopController): void {
  const runtime = internals(controller);
  expect(runtime.condition).toBeUndefined();
  expect(runtime.durationMs).toBeUndefined();
  expect(runtime.startedAtMs).toBeUndefined();
}

function expectArmed(controller: WorkerLoopController): void {
  expect(internals(controller).startedAtMs).toBeDefined();
}

// Every exit path starts from an armed loop (`--while` arms the condition and
// every loop arms `startedAtMs`), so the quiescence assertions fail on the
// base implementation, where `endLoop`/`stop`/`publishLoopFailedNotice` leave
// the armed state behind.

test('iteration budget exit leaves the controller quiescent', async () => {
  // `/loop 2` starts at iteration 1; the first turn end evaluates the
  // continue-condition and increments the counter to iteration 2, so the
  // budget check at the top of the second turn end ends the loop.
  const h = harness();
  h.controller.applyCommand("2 --while 'true' iterate the fixture work");
  expectArmed(h.controller);
  await h.controller.handleTurnEnd();
  expect(h.controller.active).toBe(true);
  await h.controller.handleTurnEnd();
  expect(h.controller.active).toBe(false);
  expectQuiescent(h.controller);
});

test('duration budget exit leaves the controller quiescent', async () => {
  // No condition flag: the duration check at the top of the first turn end is
  // what ends the loop. The fake clock advances past the one-second budget.
  const h = harness();
  h.controller.applyCommand('1s iterate the fixture work');
  expect(internals(h.controller).durationMs).toBe(1000);
  jest.advanceTimersByTime(2000);
  await h.controller.handleTurnEnd();
  expect(h.controller.active).toBe(false);
  expectQuiescent(h.controller);
});

test('condition halt exit leaves the controller quiescent', async () => {
  const h = harness();
  h.controller.applyCommand("3 --while 'false' iterate the fixture work");
  expectArmed(h.controller);
  await h.controller.handleTurnEnd();
  expect(h.controller.active).toBe(false);
  expectQuiescent(h.controller);
});

test('stop() leaves the controller quiescent', () => {
  const h = harness();
  h.controller.applyCommand("10s --while 'true' iterate the fixture work");
  expectArmed(h.controller);
  h.controller.stop();
  expect(h.controller.active).toBe(false);
  expectQuiescent(h.controller);
});

test('a failed iteration prompt leaves the controller quiescent', async () => {
  const h = harness();
  h.controller.applyCommand("5 --while 'true' iterate the fixture work");
  expectArmed(h.controller);
  fireIterationPrompts(h, 1);
  h.prompts[0]!.reject(new Error('model unavailable'));
  await flushMicrotasks();
  expect(h.controller.active).toBe(false);
  expectQuiescent(h.controller);
});

test('a restarted loop starts with a clean budget slate', async () => {
  // Consumer-visible shape of the invariant: the first loop ends on its
  // duration budget; the second loop is started with no budget at all and
  // must carry neither the expired budget nor the old condition.
  const h = harness();
  h.controller.applyCommand("1s --while 'true' first loop");
  jest.advanceTimersByTime(2000);
  await h.controller.handleTurnEnd();
  expect(h.controller.active).toBe(false);
  h.controller.applyCommand('second loop');
  expect(h.controller.active).toBe(true);
  const runtime = internals(h.controller);
  expect(runtime.durationMs).toBeUndefined();
  expect(runtime.condition).toBeUndefined();
  expect(runtime.startedAtMs).toBeDefined();
  h.controller.stop();
});

test('a prompt failure after stop() neither publishes a notice nor re-arms state', async () => {
  const h = harness();
  h.controller.applyCommand("5 --while 'true' iterate the fixture work");
  fireIterationPrompts(h, 1);
  h.controller.stop();
  expectQuiescent(h.controller);
  h.prompts[0]!.reject(new Error('late failure'));
  await flushMicrotasks();
  expect(h.notices).toHaveLength(0);
  expect(h.controller.active).toBe(false);
  expectQuiescent(h.controller);
});

test('the loop_failed notice fires for a failure while the loop is active', async () => {
  const h = harness();
  h.controller.applyCommand("5 --while 'true' iterate the fixture work");
  fireIterationPrompts(h, 1);
  h.prompts[0]!.reject(new Error('provider exploded'));
  await flushMicrotasks();
  expect(h.notices).toHaveLength(1);
  const notice = h.notices[0]!.notice;
  expect(notice.noticeType).toBe('loop_failed');
  expect(notice.level).toBe('error');
  const update = h.events.find(input => input.event.type === 'session.updated' && input.event.loop?.active === false);
  expect(update).toBeDefined();
  expectQuiescent(h.controller);
});
