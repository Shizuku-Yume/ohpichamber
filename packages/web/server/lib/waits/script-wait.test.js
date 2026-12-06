import { describe, expect, it } from 'vitest';

import { runScriptOnce } from './script-wait.js';

// Every vector below is an escape attempt against the worker's vm sandbox: a
// constructor chain or an import that would reach the worker realm's `process`
// or `require` (and through `child_process` the whole host). The sandbox holds
// when the script can only report them missing. The first-run and the
// second-run (state roundtrip) shapes are both exercised, because the state
// object was an independent escape path.
const ESCAPE_VECTORS = {
  'globalThis.constructor.constructor process': 'return globalThis.constructor.constructor("return typeof process")();',
  'globalThis.constructor.constructor require': 'return globalThis.constructor.constructor("return typeof require")();',
  'this.constructor.constructor': 'return (function () { try { return this.constructor.constructor("return typeof process")(); } catch (e) { return "threw"; } })();',
  '(function(){}).constructor require': 'try { return typeof (function () { }).constructor("return require")(); } catch (e) { return "threw"; }',
  'state.constructor.constructor': 'return state === null ? "needs-state" : state.constructor.constructor("return typeof process")();',
  'Object constructor chain': 'return ({}).constructor.constructor("return typeof process")();',
  'Error.prepareStackTrace frames': `try {
    Error.prepareStackTrace = (error, frames) => frames;
    const frames = new Error().stack;
    Error.prepareStackTrace = undefined;
    const frame = frames[0];
    return frame && frame.getThis() ? frame.getThis().constructor.constructor("return typeof process")() : "no-this";
  } catch (e) { return "threw"; }`,
  'direct process': 'return typeof process;',
  'direct require': 'return typeof require;',
  'direct global process': 'return typeof globalThis.process;',
};

const probe = async (code, options) => {
  const outcome = await runScriptOnce(code, options);
  return outcome;
};

describe('runScriptOnce sandbox', () => {
  it('runs a plain script and carries its wake and state back', async () => {
    const outcome = await runScriptOnce('return { wake: "ready", state: { count: 1 } };');
    expect(outcome).toMatchObject({ kind: 'wake', wake: 'ready', state: { count: 1 } });
  });

  it('hands the previous state to the next run as a plain object', async () => {
    const first = await runScriptOnce('return { state: { count: 41 } };');
    expect(first).toMatchObject({ kind: 'continue', state: { count: 41 } });
    const second = await runScriptOnce('return state.count + 1 === 42 ? { wake: "saw-state" } : { wake: "wrong-state" };', { state: first.state });
    expect(second).toMatchObject({ kind: 'wake', wake: 'saw-state' });
  });

  for (const [name, code] of Object.entries(ESCAPE_VECTORS)) {
    it(`blocks the escape vector on a first run: ${name}`, async () => {
      const outcome = await probe(`const probe = (${code.replace(/^return /, '').replace(/;$/, '')}); return { wake: String(probe), state: null };`);
      if (outcome.kind !== 'wake') {
        // A throw means the vector failed to evaluate at all: blocked.
        expect(['threw', 'continue']).toContain(outcome.kind);
        return;
      }
      expect(['undefined', 'threw', 'no-this', 'needs-state']).toContain(outcome.wake);
    });

    it(`blocks the escape vector after a state roundtrip: ${name}`, async () => {
      const seeded = await probe('return { state: { count: 1 } };');
      expect(seeded).toMatchObject({ kind: 'continue', state: { count: 1 } });
      const outcome = await probe(`const probe = (${code.replace(/^return /, '').replace(/;$/, '')}); return { wake: String(probe), state };`, { state: seeded.state });
      if (outcome.kind !== 'wake') {
        expect(['threw', 'continue']).toContain(outcome.kind);
        return;
      }
      expect(['undefined', 'threw', 'no-this', 'needs-state']).toContain(outcome.wake);
    });
  }

  it('cannot reach child_process even through a full constructor chain', async () => {
    const outcome = await probe(`try {
      const Fn = globalThis.constructor.constructor;
      const req = Fn("return require")();
      const cp = req("child_process");
      return { wake: "ESCAPED:" + cp.execSync("echo PWNED").toString().trim(), state: null };
    } catch (e) {
      return { wake: "blocked", state: null };
    }`);
    expect(outcome).toMatchObject({ kind: 'wake', wake: 'blocked' });
  });

  it('cannot import node modules dynamically', async () => {
    const outcome = await probe('try { const fs = await import("node:fs"); return { wake: "ESCAPED", state: null }; } catch (e) { return { wake: "blocked", state: null }; }');
    expect(outcome).toMatchObject({ kind: 'wake', wake: 'blocked' });
  });

  it('a state carrying a breakout payload in a string cannot break the embedding', async () => {
    const nasty = { text: '</script>"; process.exit(1); //' };
    const first = await probe('return { state: null };', { state: nasty });
    expect(first.kind).toBe('continue');
    const second = await probe('return { wake: typeof state.text === "string" && state.text.includes("process") ? "state-intact" : "state-lost", state };', { state: nasty });
    expect(second).toMatchObject({ kind: 'wake', wake: 'state-intact' });
  });

  it('a throwing script ends with the error, not an escape', async () => {
    const outcome = await probe('throw new Error("boom");');
    expect(outcome.kind).toBe('threw');
    if (outcome.kind === 'threw') expect(outcome.error).toContain('boom');
  });
});
