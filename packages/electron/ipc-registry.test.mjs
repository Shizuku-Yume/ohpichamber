import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createIpcRegistry } from './ipc-registry.mjs';
import { shellCommandSpecs } from './ipc-commands-shell.mjs';
import { hostCommandSpecs } from './ipc-commands-host.mjs';

const specs = { ...shellCommandSpecs, ...hostCommandSpecs };
const specCommands = Object.keys(specs);

const buildRegistry = (handlerImpl = () => null) => {
  const handlers = Object.fromEntries(specCommands.map((command) => [command, handlerImpl]));
  return createIpcRegistry(specs, handlers);
};

describe('createIpcRegistry', () => {
  test('covers every desktop command with a schema and a handler', () => {
    expect(specCommands.length).toBe(99);
    for (const command of specCommands) {
      expect(command.startsWith('desktop_')).toBe(true);
      expect(specs[command].schema).toBeInstanceOf(z.ZodType);
      expect(typeof specs[command].remoteSafe).toBe('boolean');
    }
    expect(buildRegistry().has('desktop_hosts_get')).toBe(true);
    expect(buildRegistry().has('desktop_nope')).toBe(false);
  });

  test('throws at construction when the spec and handler key sets differ', () => {
    expect(() => createIpcRegistry({ a: { schema: z.object({}), remoteSafe: false } }, {}))
      .toThrow(/missing handlers: a/);
    expect(() => createIpcRegistry({}, { b: () => null }))
      .toThrow(/handlers without spec: b/);
  });

  test('rejects malformed arguments before the handler runs', async () => {
    const registry = buildRegistry(() => {
      throw new Error('handler must not run');
    });
    for (const command of specCommands) {
      await expect(registry.dispatch(command, null, 'not-an-object')).rejects.toThrow(`Invalid arguments for ${command}`);
    }
  });

  test('unknown commands throw the message BrowserPane matches for version skew', async () => {
    // Version-skew contract: a newer UI invoking a command an older desktop
    // build does not have gets this exact message, which BrowserPane's
    // driveStep turns into the "update the desktop app" notice. The commands
    // the UI pins for this (desktop_browser_drive, desktop_browser_stage_upload,
    // desktop_collect_local_diagnostics) are wired in the registry now, so the
    // shape is pinned through a command that never existed.
    const registry = buildRegistry();
    await expect(registry.dispatch('desktop_never_existed', null, {})).rejects.toThrow('Unknown desktop command: desktop_never_existed');
  });

  test('parses args once and hands the parsed output to the handler', async () => {
    const seen = [];
    const registry = createIpcRegistry(
      { desktop_demo: { schema: z.object({ port: z.number() }), remoteSafe: false } },
      { desktop_demo: (browserWindow, args) => { seen.push(args); return 'done'; } },
    );
    await expect(registry.dispatch('desktop_demo', null, { port: 3, extra: 'dropped' })).resolves.toBe('done');
    expect(seen).toEqual([{ port: 3 }]);
  });

  test('the remote-safe set equals the specs with remoteSafe true', () => {
    const registry = buildRegistry();
    const expected = new Set(specCommands.filter((command) => specs[command].remoteSafe === true));
    expect(registry.remoteSafeCommands).toEqual(expected);
    expect(expected.size).toBeGreaterThan(0);
    expect(registry.remoteSafeCommands.has('desktop_hosts_get')).toBe(true);
    expect(registry.remoteSafeCommands.has('desktop_host_probe')).toBe(false);
  });
});
