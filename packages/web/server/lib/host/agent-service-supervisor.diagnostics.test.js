import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAgentServiceSupervisor } from './agent-service-supervisor.js';

const registry = {
  reapOrphanedProcesses: vi.fn(async () => ({ inspected: 0, reaped: 0 })),
  registerManagedProcess: vi.fn(async () => {}),
  unregisterManagedProcess: vi.fn(async () => {}),
  terminateManagedProcess: vi.fn(async () => false),
};

const createChild = (pid = 50001) => {
  const child = new EventEmitter();
  Object.assign(child, {
    pid,
    connected: true,
    exitCode: null,
    signalCode: null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    send(_message, callback) { callback?.(null); },
    kill(signal) {
      this.connected = false;
      this.signalCode = signal;
      queueMicrotask(() => { this.emit('exit', null, signal); this.emit('close'); });
      return true;
    },
  });
  queueMicrotask(() => child.stdout.write(`${JSON.stringify({ type: 'agent-service.listening', port: 41000 })}\n`));
  return child;
};

const services = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop();
});

describe('Agent Service diagnostics', () => {
  it('records one root/generation-tagged worker line, redacts secrets, and bounds the buffer', async () => {
    const child = createChild();
    const logged = [];
    let spawnOptions;
    const service = createAgentServiceSupervisor({
      bunPath: '/usr/bin/bun',
      entrypoint: '/srv/agent-service/index.js',
      registry,
      maxDiagnostics: 5,
      diagnosticsLevel: 'warn',
      logDiagnostic: line => logged.push(line),
      spawn: (_file, _args, options) => { spawnOptions = options; return child; },
      fetchImpl: async () => Response.json({ ready: true, engine: 'omp', version: '1.0.0' }),
    });
    services.push(service);
    await service.start();

    child.stderr.write(`${JSON.stringify({
      type: 'agent-service.diagnostic', level: 'error', rootSessionId: 'root-session',
      workerGeneration: 'generation-1', message: 'Authorization: Bearer abc123 password="two words" api_key=sk-live12345678',
    })}\n`);

    const entries = service.getDiagnostics();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ source: 'worker', level: 'error', rootSessionId: 'root-session', workerGeneration: 'generation-1' });
    expect(entries[0].message).not.toContain('abc123');
    expect(entries[0].message).not.toContain('two words');
    expect(entries[0].message).not.toContain('sk-live12345678');
    expect(entries[0].message).toContain('[REDACTED]');
    expect(logged).toHaveLength(1);
    expect(spawnOptions.env.OHPICHAMBER_AGENT_DIAGNOSTICS_LEVEL).toBe('warn');

    child.stderr.write(`${JSON.stringify({
      type: 'agent-service.diagnostic', level: 'error', rootSessionId: 'root-session',
      workerGeneration: 'generation-1', message: 'Worker initialization failed (SERVICE_UNAVAILABLE)',
    })}\n`);
    expect(service.getDiagnostics().at(-1)).toMatchObject({
      source: 'worker', level: 'error', message: 'Worker initialization failed (SERVICE_UNAVAILABLE)',
    });

    child.stderr.write('x'.repeat(20_000));
    expect(service.getDiagnostics().at(-1).message.length).toBeLessThanOrEqual(2_048);

    for (let index = 0; index < 2_000; index += 1) child.stderr.write(`raw service line ${index}\n`);
    expect(service.getDiagnostics()).toHaveLength(5);
    expect(logged.length).toBeLessThan(30);
  });

  it('reports fixed service error categories without copying paths or credentials', async () => {
    const child = createChild(50003);
    const logged = [];
    const service = createAgentServiceSupervisor({
      bunPath: '/usr/bin/bun', entrypoint: '/srv/agent-service/index.js', registry,
      diagnosticsLevel: 'error', logDiagnostic: line => logged.push(line),
      spawn: () => child,
      fetchImpl: async () => {
        child.stderr.write('error: file lock /private/project/state: Operation not per');
        child.stderr.write('mitted (os error 1)\r\n');
        child.stderr.write([
          'error: EACCES opening C:\\Users\\private\\config.yml token=private-token',
          'error: dlopen(/private/module.node) failed; Authorization: Bearer private-bearer',
          'error: Cannot find package "private-package" from "/private/application"',
          'ohpichamber://connect?v=2&p=private-pairing',
          '{"type":"unexpected","message":"private-message"}',
          '',
        ].join('\n'));
        return Response.json({ ready: true, engine: 'omp', version: '1.0.0' });
      },
    });
    services.push(service);
    await service.start();
    child.stderr.write('error: EPERM opening /private/other\n');

    const messages = [
      'Agent Service (starting): file lock denied',
      'Agent Service (starting): permission denied (EACCES)',
      'Agent Service (starting): native library failed to load',
      'Agent Service (starting): runtime module not found',
      'Agent Service wrote unstructured stderr',
      'Agent Service wrote unstructured stderr',
      'Agent Service (ready): operation not permitted (EPERM)',
    ];
    expect(service.getDiagnostics()).toEqual(messages.map(message => ({
      at: expect.any(String), source: 'service', level: 'error', message,
    })));
    expect(logged).toEqual(messages.map(message => `[agent-service] ${message}`));
  });

  it('keeps the category of an unterminated error from a child that exits before listening', async () => {
    const closed = Promise.withResolvers();
    const logged = [];
    const service = createAgentServiceSupervisor({
      entrypoint: 'unused', registry, restartMaxAttempts: 0,
      diagnosticsLevel: 'error', logDiagnostic: line => logged.push(line),
      spawn: (_file, _args, options) => {
        const child = spawn(process.execPath, ['-e', 'process.stderr.write("ERR_DLOPEN_FAILED: /private/addon.node", () => process.exit(1))'], options);
        child.once('close', closed.resolve);
        return child;
      },
    });
    services.push(service);
    await expect(service.start()).rejects.toThrow();
    await closed.promise;
    expect(service.getDiagnostics()).toContainEqual(expect.objectContaining({
      source: 'service', level: 'error', message: expect.stringContaining('native library failed to load'),
    }));
    expect(logged.join('\n')).toContain('native library failed to load');
    expect(JSON.stringify([logged, service.getDiagnostics()])).not.toContain('private');
  });

  it('records nothing when diagnostics are off', async () => {
    const child = createChild(50002);
    const logged = [];
    const service = createAgentServiceSupervisor({
      bunPath: '/usr/bin/bun', entrypoint: '/srv/agent-service/index.js', registry,
      diagnosticsLevel: 'off', logDiagnostic: line => logged.push(line),
      spawn: () => child,
      fetchImpl: async () => Response.json({ ready: true, engine: 'omp', version: '1.0.0' }),
    });
    services.push(service);
    await service.start();
    child.stderr.write(`${JSON.stringify({ type: 'agent-service.diagnostic', level: 'error', message: 'ignored' })}\n`);
    child.stderr.write('error: EACCES opening /private/ignored\n');
    expect(service.getDiagnostics()).toEqual([]);
    expect(logged).toEqual([]);
  });
});
