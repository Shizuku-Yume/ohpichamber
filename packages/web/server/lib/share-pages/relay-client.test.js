import crypto from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  createRelayShareSigner,
  createShareRelayClient,
  relayHttpBase,
  resolveShareRelayBase,
} from './relay-client.js';

const memoryKeyStore = () => {
  const entries = new Map();
  return {
    generation: () => 0,
    getOrCreate: async (name, create) => {
      if (!entries.has(name)) entries.set(name, await create());
      return entries.get(name);
    },
  };
};

// The relay's check (apps/relay/src/share/routes.ts verifyHost), in WebCrypto.
const relayVerifies = async (request) => {
  const headers = request.headers;
  const jwk = JSON.parse(Buffer.from(headers['x-ohpichamber-pk'], 'base64url').toString('utf8'));
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const serverId = Buffer.from(await crypto.webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))).toString('base64url');
  const bodyHash = Buffer.from(await crypto.webcrypto.subtle.digest('SHA-256', request.body)).toString('base64url');
  const payload = `${headers['x-ohpichamber-ts']}.share.${serverId}.POST.${request.url.pathname}.${bodyHash}.${headers['x-ohpichamber-share'] ?? ''}`;
  const key = await crypto.webcrypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(headers['x-ohpichamber-sig'], 'base64url'), new TextEncoder().encode(payload));
};

describe('share relay client', () => {
  it('signs every call the way the relay verifies it', async () => {
    const requests = [];
    const fetchImpl = vi.fn(async (url, init) => {
      requests.push({ url, ...init });
      return new Response(JSON.stringify({ id: 'x', url: 'u', states: [] }), { status: 200 });
    });
    const client = createShareRelayClient({ getSigner: createRelayShareSigner({ crypto, relayKeyStore: memoryKeyStore() }), fetchImpl });

    await client.create('https://relay.test', new Uint8Array([1, 2, 3]), { kind: 'page', wantsAnswer: false, expiresAt: 5, authHash: 'h' });
    await client.states('https://relay.test', ['a', 'b']);
    await client.close('https://relay.test/prefix', 'a');

    expect(requests.map(({ url }) => url.toString())).toEqual(['https://relay.test/p', 'https://relay.test/p/states', 'https://relay.test/prefix/p/a/close']);
    expect(JSON.parse(Buffer.from(requests[0].headers['x-ohpichamber-share'], 'base64url').toString())).toEqual({ kind: 'page', wantsAnswer: false, expiresAt: 5, authHash: 'h' });
    for (const request of requests) expect(await relayVerifies(request)).toBe(true);
  });

  it('batches state reads by the relay limit of 50', async () => {
    const fetchImpl = vi.fn(async (_url, init) => new Response(JSON.stringify({ states: JSON.parse(init.body).ids.map((id) => ({ id, status: 'open' })) })));
    const client = createShareRelayClient({ getSigner: createRelayShareSigner({ crypto, relayKeyStore: memoryKeyStore() }), fetchImpl });
    const states = await client.states('https://relay.test', Array.from({ length: 120 }, (_, index) => `s${index}`));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(states).toHaveLength(120);
  });

  it('carries the relay status on a refusal', async () => {
    const client = createShareRelayClient({
      getSigner: createRelayShareSigner({ crypto, relayKeyStore: memoryKeyStore() }),
      fetchImpl: async () => new Response('Share too large', { status: 413 }),
    });
    await expect(client.close('https://relay.test', 'a')).rejects.toMatchObject({ status: 413 });
  });
});

describe('where shares go', () => {
  it('derives the HTTP origin from the relay WebSocket address', () => {
    expect(relayHttpBase('wss://relay.openchamber.dev/ws')).toBe('https://relay.openchamber.dev');
    expect(relayHttpBase('ws://localhost:8788/ws')).toBe('http://localhost:8788');
    expect(relayHttpBase('wss://acme.test/relay/ws')).toBe('https://acme.test/relay');
  });

  it('uses the configured relay setting and refuses an unconfigured relay', () => {
    expect(() => resolveShareRelayBase(null)).toThrow('No share relay URL is configured');
    expect(resolveShareRelayBase({ privateRelay: { relayUrl: 'wss://mine.test/ws' } })).toBe('https://mine.test');
    expect(resolveShareRelayBase({ privateRelay: { relayUrl: 'ws://localhost:8788/ws' } })).toBe('http://localhost:8788');
  });
});
