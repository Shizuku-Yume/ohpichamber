import http from 'node:http';
import express from 'express';
import compression from 'compression';
import type { Request, Response } from './lib/shared/http-contracts.js';
import { isString } from './lib/shared/object-guards.js';
import { allowsLocalDevOrigins, buildFrameAncestorsPolicy, createClientCorsMiddleware } from './lib/security/request-security.js';
import { shouldSkipApiCompression } from './lib/server-frame/env-flags.js';

function headerIncludesEventStream(value: string | string[] | number | undefined): boolean {
 if (isString(value)) {
  return value.toLowerCase().includes('text/event-stream');
 }

 if (Array.isArray(value)) {
  return value.some((entry) => isString(entry) && entry.toLowerCase().includes('text/event-stream'));
 }

 return false;
}

const SSE_PATH_PREFIXES = [
 '/api/event',
 '/api/global/event',
 '/api/notifications/stream',
 '/api/ohpichamber/events',
 '/api/ohpichamber/realtime-proxy/sse',
];

function shouldSkipCompression(req: Request, res: Response): boolean {
 if (process.env.OHPICHAMBER_RUNTIME === 'desktop') {
  return true;
 }

 if (headerIncludesEventStream(req.headers.accept)) {
  return true;
 }

 const pathname = req.path || req.url || '';
 if ((pathname === '/api' || pathname.startsWith('/api/')) && shouldSkipApiCompression(process)) {
  return true;
 }

 for (const prefix of SSE_PATH_PREFIXES) {
  if (pathname === prefix) {
   return true;
  }
 }

 return headerIncludesEventStream(res.getHeader('Content-Type'));
}

export function createRuntimeHttpApp() {
 const app = express();
 const serverStartedAt = new Date().toISOString();
 const allowLocalDevOrigins = allowsLocalDevOrigins(process.env);
 const frameAncestorsPolicy = buildFrameAncestorsPolicy({
  allowLocalDevOrigins,
  extra: process.env.OHPICHAMBER_FRAME_ANCESTORS,
 });
 app.set('trust proxy', 'loopback, linklocal, uniquelocal');
 app.use((req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (!req.path.startsWith('/api/preview/proxy/')) {
   res.setHeader('X-Content-Type-Options', 'nosniff');
   res.setHeader('Referrer-Policy', 'same-origin');
   res.setHeader('Content-Security-Policy', frameAncestorsPolicy);
  }
  next();
 });
 app.get('/robots.txt', (_req, res) => {
  res.type('text/plain').send('User-agent: *\nDisallow: /\n');
 });
 app.use(createClientCorsMiddleware(allowLocalDevOrigins));
 app.use(compression({
  filter: (req, res) => {
   if (shouldSkipCompression(req, res)) return false;
   return compression.filter(req, res);
  },
  threshold: 1024,
 }));
 return { app, httpServer: http.createServer(app), serverStartedAt };
}
