import { createServer } from 'node:http';
import express from 'express';
import { expect, test, vi } from 'vitest';
import { registerGitStatusBatchRoute } from './status-batch.js';

test('streams fast and failed directories while a slow directory is still running', async () => {
  const slow = Promise.withResolvers();
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
  const app = express();
  app.use(express.json());
  registerGitStatusBatchRoute(app, async (directory) => {
    if (directory === '/slow') await slow.promise;
    if (directory === '/bad') throw new Error('fatal: cannot open /home/alice/private/repo/.git/HEAD');
    return { isGitRepository: true, status: { current: 'main' } };
  });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/git/status/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directories: ['/slow', '/fast', '/bad'] }),
    });
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    const reader = response.body.getReader();
    let prefix = '';
    while (!prefix.includes('/bad') || !prefix.includes('/fast')) {
      const chunk = await reader.read();
      prefix += new TextDecoder().decode(chunk.value);
    }
    expect(prefix).not.toContain('/slow');
    expect(prefix).not.toContain('/home/alice/private');
    expect(prefix).not.toContain('fatal: cannot open');
    const badLine = prefix.split('\n').find((line) => line.includes('/bad'));
    const badEntry = JSON.parse(badLine);
    expect(badEntry.error).toBe('The git status could not be read.');
    expect(badEntry.code).toBeNull();
    slow.resolve();
    let suffix = '';
    for (; ;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      suffix += new TextDecoder().decode(chunk.value);
    }
    expect(suffix).toContain('/slow');
  } finally {
    slow.resolve();
    consoleError.mockRestore();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('passes a string error code through and redacts the server-side log', async () => {
  const entries = [];
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
  const app = express();
  app.use(express.json());
  registerGitStatusBatchRoute(app, async (directory) => {
    if (directory === '/unreadable') {
      throw Object.assign(new Error("fatal: cannot change to '/unreadable': I/O error"), { code: 'GIT_REPOSITORY_UNREADABLE' });
    }
    if (directory === '/numeric-code') {
      throw Object.assign(new Error("fatal: cannot change to '/numeric-code': I/O error"), { code: 128 });
    }
    return { isGitRepository: true, status: { current: 'main' } };
  });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/git/status/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ directories: ['/unreadable', '/numeric-code'] }),
    });
    const text = await response.text();
    for (const line of text.split('\n')) {
      if (line.trim()) entries.push(JSON.parse(line));
    }
    expect(text).not.toContain('fatal: cannot change to');
    const unreadable = entries.find((entry) => entry.directory === '/unreadable');
    expect(unreadable.error).toBe('The git status could not be read.');
    expect(unreadable.code).toBe('GIT_REPOSITORY_UNREADABLE');
    const numeric = entries.find((entry) => entry.directory === '/numeric-code');
    expect(numeric.error).toBe('The git status could not be read.');
    expect(numeric.code).toBeNull();
    const logText = consoleError.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logText).toContain('Failed to read git status batch entry');
    expect(logText).toContain('fatal: cannot change to');
    expect(logText).toContain('[redacted]');
    expect(logText).not.toContain('/unreadable');
    expect(logText).not.toContain('/numeric-code');
  } finally {
    consoleError.mockRestore();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test('bounds workers and stops admitting queued directories after disconnect', async () => {
  const gate = Promise.withResolvers();
  const admitted = [];
  const app = express();
  app.use(express.json());
  registerGitStatusBatchRoute(app, async (directory) => {
    admitted.push(directory);
    await gate.promise;
    return { isGitRepository: true, status: {} };
  });
  const server = createServer(app);
  const disconnected = Promise.withResolvers();
  server.on('request', (_req, res) => res.on('close', () => disconnected.resolve()));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/git/status/batch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ directories: Array.from({ length: 20 }, (_, i) => `/repo-${i}`) }),
    });
    expect(response.ok).toBe(true);
    expect(admitted).toHaveLength(4);
    controller.abort();
    await disconnected.promise;
    gate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    expect(admitted).toHaveLength(4);
  } finally {
    gate.resolve();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
