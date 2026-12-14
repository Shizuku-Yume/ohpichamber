import type { IncomingMessage } from 'node:http';
import type { Request } from '../shared/http-contracts.js';
import type { JsonValue } from '../shared/json-values.js';
import type { ClientInput, RemoteClient } from '../client-auth/contracts.js';

export type AuthRequest = Pick<IncomingMessage, 'headers' | 'method' | 'url'> & Partial<Pick<Request, 'query' | 'originalUrl' | 'baseUrl' | 'path' | 'secure'>>;
export type CookieResponse = { setHeader: (name: string, value: string) => void } | null;

export interface SessionCreated {
  authenticated: true;
  clientToken?: string;
  client?: RemoteClient;
}

interface AuthInput extends ClientInput {
  issueSessionToken?: JsonValue;
  password?: JsonValue;
  trustDevice?: JsonValue;
  issueClientToken?: JsonValue;
  clientLabel?: JsonValue;
}

const hasAuthInput = (value: unknown): value is AuthInput => value != null;
export const hasErrorDetails = (value: unknown): value is { message?: unknown; statusCode?: unknown } => value != null;
export const readBody = (req: Request) => hasAuthInput(req.body) ? req.body : undefined;
export const isTrustedDeviceRequest = (value: AuthInput['trustDevice']) => value === true;
