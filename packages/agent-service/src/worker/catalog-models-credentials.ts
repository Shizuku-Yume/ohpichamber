import { createHash } from 'node:crypto';
import { oauthAccountKey, type AuthApiKeyOptions, type ResolvedApiKey } from '@oh-my-pi/pi-ai';
import { cfgDisabledProviders } from '@oh-my-pi/pi-coding-agent/config/model-settings';
import { invalidateCommandConfig, resolveConfigValue } from '@oh-my-pi/pi-coding-agent/config/resolve-config-value';
import type { NativeModelsContext } from './catalog-models-store.ts';

export type BoundProviderCredentialResolution =
 | { bound: false }
 | { bound: true; credential: ResolvedApiKey | undefined };

export function credentialReference(providerId: string, id: number): string {
 return `credential_${createHash('sha256').update(`${providerId}\0${id}`).digest('hex').slice(0, 24)}`;
}

export async function resolveBoundCredential(
 context: NativeModelsContext,
 providerId: string,
 reference: string,
 sessionId: string | undefined,
 options?: AuthApiKeyOptions,
): Promise<ResolvedApiKey | undefined> {
 if (options?.signal?.aborted) return undefined;
 if (cfgDisabledProviders.get(context.settings).includes(providerId)) return undefined;
 const row = context.authStorage.credentials.list(providerId)
  .find(candidate => candidate.disabledCause === null
   && credentialReference(providerId, candidate.id) === reference);
 if (!row) return undefined;
 if (row.credential.type === 'api_key') {
  if (options?.forceRefresh) invalidateCommandConfig(row.credential.key);
  const apiKey = await resolveConfigValue(row.credential.key);
  if (!apiKey || options?.signal?.aborted) return undefined;
  return { apiKey, credentialId: row.id };
 }
 const accountAccess = options?.accountIds
  ? undefined
  : options?.modelId ? context.modelRegistry.find(providerId, options.modelId)?.accountAccess : undefined;
 const accountIds = options?.accountIds ?? (accountAccess ? Object.keys(accountAccess) : undefined);
 const accountKey = oauthAccountKey(row.credential);
 if (accountIds && accountIds.length > 0 && (accountKey === undefined || !accountIds.includes(accountKey))) {
  return undefined;
 }
 const targetSessionId = sessionId ?? context.currentNativeSessionId();
 if (targetSessionId && !context.authStorage.sessions.pin(providerId, targetSessionId, row.id)) {
  return undefined;
 }
 const accessOptions: AuthApiKeyOptions = {
  baseUrl: options?.baseUrl,
  modelId: options?.modelId,
  forceRefresh: options?.forceRefresh,
  refreshReason: options?.refreshReason,
  signal: options?.signal,
 };
 if (accountIds) accessOptions.accountIds = accountIds;
 const access = await context.authStorage.oauth.accessById(providerId, row.id, accessOptions);
 if (!access?.ok) return undefined;
 return {
  apiKey: access.accessToken,
  credentialId: access.credentialId ?? row.id,
  oauthIdentity: {
   orgId: access.orgId,
   region: access.region,
   inferenceRegion: access.inferenceRegion,
  },
 };
}
