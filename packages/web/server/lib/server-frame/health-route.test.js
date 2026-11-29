import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { registerHealthRoute } from './health-route.js';

const snapshot = () => ({
  agentService: {
    phase: 'ready',
    pid: 4242,
    port: 4321,
    ompVersion: '19.2.1',
  },
  desktopNotifyEnabled: true,
  planModeExperimentalEnabled: false,
  apiOnly: false,
  futureDiagnosticField: '/home/me/private',
});

const dependencies = (overrides = {}) => ({
  getHealthSnapshot: snapshot,
  resolveServerId: async () => 'srv-1',
  openchamberVersion: '1.2.3',
  runtimeName: 'web',
  compatibility: {
    apiVersion: 1,
    minClientApiVersion: 1,
    capabilities: ['api.health.v1'],
  },
  isLocalPeer: () => true,
  ...overrides,
});

describe('health route', () => {
  it('answers a non-local caller with liveness only and drops Agent Service internals', async () => {
    const app = express();
    registerHealthRoute({ ...dependencies({ isLocalPeer: () => false }), app });

    const response = await request(app).get('/health').expect(200);
    const { timestamp, ...rest } = response.body;
    expect(Number.isNaN(Date.parse(timestamp))).toBe(false);
    expect(rest).toEqual({
      status: 'ok',
      openchamberVersion: '1.2.3',
      runtime: 'web',
      compatibility: {
        apiVersion: 1,
        minClientApiVersion: 1,
        capabilities: ['api.health.v1'],
      },
      serverId: 'srv-1',
    });
    expect(JSON.stringify(response.body)).not.toMatch(/home\/me|4242|4321|19\.2\.1|agentService|desktopNotifyEnabled|planModeExperimentalEnabled|apiOnly/);
  });

  it('answers a local caller with every snapshot field', async () => {
    const app = express();
    registerHealthRoute({ ...dependencies(), app });

    const response = await request(app).get('/health').expect(200);
    expect(response.body.agentService).toEqual({
      phase: 'ready',
      pid: 4242,
      port: 4321,
      ompVersion: '19.2.1',
    });
    expect(response.body.desktopNotifyEnabled).toBe(true);
    expect(response.body.planModeExperimentalEnabled).toBe(false);
    expect(response.body.apiOnly).toBe(false);
    expect(response.body.futureDiagnosticField).toBe('/home/me/private');
    expect(response.body.serverId).toBe('srv-1');
  });
});
