import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerGuestRoutes } from './routes.js';
import { beginGuestServiceHost, stopAllGuestServices } from './service.js';

const roots = [];
afterEach(async () => {
  await stopAllGuestServices();
  beginGuestServiceHost();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

const fixture = async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'oc-guest-privacy-')));
  roots.push(root);
  const packageRoot = path.join(root, 'package');
  await fs.mkdir(packageRoot, { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'package.json'), JSON.stringify({
    name: 'leaky', version: '1.0.0', ohpichamber: {
      apiVersion: 1,
      contributes: {
        panel: { id: 'leaky', name: 'Leaky', icon: 'apps', entry: 'index.html' },
        service: { entry: 'service.js', runtime: 'host' },
      },
    },
  }));
  await fs.writeFile(path.join(packageRoot, 'index.html'), '<html></html>');
  await fs.writeFile(path.join(packageRoot, 'service.js'), 'process.exit(3);');
  const app = express();
  registerGuestRoutes(app, { ohpichamberDataDir: root, resolveGitBinaryForSpawn: () => 'git' });
  await request(app).post('/api/guests').send({ path: packageRoot }).expect(201);
  await request(app).put('/api/guests/leaky/capabilities').send({ granted: ['service'] }).expect(200);
  return { app, root, packageRoot };
};

describe('service failure answers keep child output off the wire', () => {
  it('answers a start failure with a fixed 502 sentence that carries neither paths nor token-like output', async () => {
    const { app, root, packageRoot } = await fixture();
    const privateDir = path.join(root, 'private-home');
    const tokenLike = 'ghp_A1b2C3d4E5f6A7b8C9d0E1f2A3b4C5d6';
    await fs.writeFile(
      path.join(packageRoot, 'service.js'),
      `console.error('listen failed at ${privateDir} with token=${tokenLike}'); process.exit(3);`,
    );

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    let response;
    try {
      response = await request(app)
        .post('/api/guests/leaky/service/request')
        .send({ method: 'GET', path: '/ping' });
    } finally {
      consoleError.mockRestore();
    }

    expect(response.status).toBe(502);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body.code).toBe('OPERATION_FAILED');
    expect(response.body.details).toEqual({ reason: 'SERVICE_FAILED' });
    expect(response.body.detail).toBe("The extension's service failed to start.");
    const body = JSON.stringify(response.body);
    expect(body).not.toContain(privateDir);
    expect(body).not.toContain(tokenLike);
    expect(body).not.toContain(root);
  });

  it('serves the raw startup output only through the authenticated diagnostics route', async () => {
    const { app, packageRoot } = await fixture();
    await fs.writeFile(path.join(packageRoot, 'service.js'), "console.error('no docker socket'); process.exit(3);");

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    try {
      await request(app).post('/api/guests/leaky/service/request').send({ method: 'GET', path: '/ping' }).expect(502);
    } finally {
      consoleError.mockRestore();
    }

    const failure = await request(app).get('/api/guests/leaky/service/failure').expect(200);
    expect(failure.body.failure.output).toContain('no docker socket');
  });

  it('answers a mid-request service crash with a fixed 502 sentence', async () => {
    const { app, packageRoot } = await fixture();
    await fs.writeFile(path.join(packageRoot, 'service.js'), `import http from 'node:http';
http.createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer ' + process.env.OHPICHAMBER_SERVICE_TOKEN) {
    res.writeHead(401);
    res.end();
    return;
  }
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"ok":true}');
    return;
  }
  process.exit(3);
}).listen(Number(process.env.OHPICHAMBER_SERVICE_PORT), '127.0.0.1');`);

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => { });
    let response;
    try {
      response = await request(app)
        .post('/api/guests/leaky/service/request')
        .send({ method: 'GET', path: '/ping' });
    } finally {
      consoleError.mockRestore();
    }

    expect(response.status).toBe(502);
    expect(response.body.details).toEqual({ reason: 'REQUEST_FAILED' });
    expect(response.body.detail).toBe('The service could not answer the request.');
  });

  it('logs the captured child output once through redaction instead of answering with it', async () => {
    const { app, root, packageRoot } = await fixture();
    const tokenLike = 'ghp_A1b2C3d4E5f6A7b8C9d0E1f2A3b4C5d6';
    await fs.writeFile(
      path.join(packageRoot, 'service.js'),
      `console.error('failure in ${root} token=${tokenLike}'); process.exit(3);`,
    );

    const lines = [];
    const consoleError = vi.spyOn(console, 'error').mockImplementation((...args) => {
      lines.push(args.map((part) => String(part)).join(' '));
    });
    try {
      await request(app).post('/api/guests/leaky/service/request').send({ method: 'GET', path: '/ping' }).expect(502);
    } finally {
      consoleError.mockRestore();
    }

    const mentions = lines.filter((line) => line.includes(tokenLike));
    expect(mentions).toHaveLength(1);
    expect(mentions[0]).toContain('Guest service failure:');
  });
});
