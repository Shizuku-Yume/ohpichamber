import type { IncomingMessage } from 'node:http';
import type { Response } from '../shared/http-contracts.js';

export type BrowserControlResponse = Response;

export type BrowserControlHandler = (
  req: IncomingMessage & { body?: unknown; params: Record<string, string | undefined> },
  res: BrowserControlResponse,
  next: (error?: Error) => void,
) => void;

export interface BrowserControlApp {
  post: (path: string, ...handlers: BrowserControlHandler[]) => void;
  get: (path: string, handler: BrowserControlHandler) => void;
}
