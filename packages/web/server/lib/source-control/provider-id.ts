import { isTagString } from '../shared/guards.js';
const PROVIDER_ID = /^[a-z][a-z0-9-]{0,31}$/;

export type ProviderId = string;

const RESERVED_PROVIDER_IDS = Object.freeze(['guest', 'link', 'external', 'repository']);

export const isProviderId = (value: unknown): value is ProviderId => isTagString(value)
  && PROVIDER_ID.test(value);

export const isReservedProviderId = (value: string) => RESERVED_PROVIDER_IDS.includes(value);

export const isProviderUserId = (instance: string, value: unknown): value is string => {
  if (typeof value !== 'string' || !value.startsWith(`${instance}#`)) return false;
  return /^\d+$/.test(value.slice(instance.length + 1));
};

export const isProviderUsername = (value: unknown): value is string => isTagString(value)
  && /^[\x20-\x39\x3b-\x7e]{1,256}$/.test(value) && value.trim() === value;
