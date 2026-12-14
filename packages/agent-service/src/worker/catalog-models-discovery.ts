import { z } from 'zod';
import { AUTHENTICATED_SENTINEL, getEnvApiKeyName } from '@oh-my-pi/pi-ai';
import { resolveConfigHeaders, resolveConfigValue } from '@oh-my-pi/pi-coding-agent/config/resolve-config-value';
import { isDiscoveryBearerApiKey } from '@oh-my-pi/pi-coding-agent/config/model-provider-discovery';
import {
  ProviderModelDiscoveryRequestSchema, ProviderModelDiscoveryResultSchema,
  type ProviderModelDiscoveryRequest, type ProviderModelDiscoveryResult,
} from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import { catalogModelInfo } from './catalog-model-info.ts';
import type { NativeModels } from './catalog-models.ts';
import type { ModelCatalogStore } from './catalog-models-store.ts';
import { resolveBoundCredential } from './catalog-models-credentials.ts';
import { customProviderBaseUrl } from './catalog-models-provider.ts';

function discoveryProtocolFor(request: ProviderModelDiscoveryRequest): 'chat-completions' | 'responses' | 'messages' | 'generate-content' {
 if (request.protocol !== undefined) return request.protocol;
 switch (request.nativeApi) {
  case 'anthropic-messages':
  case 'bedrock-converse-stream':
   return 'messages';
  case 'google-generative-ai':
  case 'google-gemini-cli':
  case 'google-vertex':
   return 'generate-content';
  case 'openai-responses':
  case 'openai-codex-responses':
  case 'azure-openai-responses':
   return 'responses';
  default:
   return 'chat-completions';
 }
}

function sameDiscoveryEndpoint(left: string | undefined | null, right: string | undefined | null): boolean {
 if (!left || !right) return false;
 try {
  const a = new URL(left);
  const b = new URL(right);
  return a.origin === b.origin
   && a.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '')
   && a.search === b.search;
 } catch {
  return left === right;
 }
}

export async function discoverProviderModels(
 store: ModelCatalogStore,
 catalog: Pick<NativeModels, 'defaultCredentialRef'>,
 input: ProviderModelDiscoveryRequest,
): Promise<ProviderModelDiscoveryResult> {
 const request = ProviderModelDiscoveryRequestSchema.parse(input);
 const protocol = discoveryProtocolFor(request);
 try {
  const state = await store.load();
  await store.context.authStorage.credentials.reload();
  const configured = request.providerId ? state.metadata.providers[request.providerId] : undefined;
  const nativeProvider = request.providerId ? state.config.providers?.[request.providerId] : undefined;
  const providerEndpoint = configured?.endpoint ?? nativeProvider?.baseUrl
   ?? (request.providerId ? store.context.modelRegistry.getProviderBaseUrl(request.providerId) : undefined);
  // A saved root endpoint is authoritative until its configuration is updated.
  const baseUrl = sameDiscoveryEndpoint(providerEndpoint, request.endpoint)
   ? request.endpoint : customProviderBaseUrl(request.endpoint, protocol);
  const matchesConfigured = configured !== undefined
   && sameDiscoveryEndpoint(configured.endpoint, baseUrl)
   && configured.protocol === protocol;
  // Native models.yml providers have no OhPiChamber metadata entry, yet OMP
  // resolves their credentials and headers against this same base URL.
  const ownsEndpoint = request.providerId !== undefined && sameDiscoveryEndpoint(providerEndpoint, baseUrl);
  const headers = new Headers(ownsEndpoint ? {
   ...await resolveConfigHeaders(nativeProvider?.headers),
   ...(configured && matchesConfigured ? state.metadata.providerHeaders[configured.providerId] : undefined),
  } : undefined);
  for (const [name, value] of Object.entries(request.headers ?? {})) headers.set(name, value);
  let apiKey = request.apiKey;
  const source = request.providerId ? store.context.authStorage.keys.source(request.providerId) : undefined;
  const storedSource = !source || source.kind === 'api_key' || source.kind === 'oauth';
  const reference = request.credentialRef ?? (configured && matchesConfigured && storedSource ? catalog.defaultCredentialRef(configured.providerId) : null);
  if (!apiKey && reference) {
   if (!request.providerId) throw new ProjectionError(422, 'INVALID_REQUEST', 'Credential discovery requires a provider identity');
   const credential = await resolveBoundCredential(store.context, request.providerId, reference, undefined);
   if (!credential) throw new ProjectionError(422, 'PROVIDER_UNAVAILABLE', 'Selected provider credential is unavailable');
   apiKey = credential.apiKey;
  }
  if (!apiKey && !reference && ownsEndpoint && request.providerId) {
   const resolved = await store.context.authStorage.keys.get(request.providerId, undefined, { baseUrl });
   // OMP keeps keyless-mode placeholders out of discovery bearers; ambient
   // auth (a cloud profile, ADC) has no bearer to send either.
   if (resolved && isDiscoveryBearerApiKey(resolved) && resolved !== AUTHENTICATED_SENTINEL) apiKey = resolved;
  }
  // A models.yml `apiKey` naming an environment variable the runtime does not
  // define resolves to its literal text in OMP, so the request leaves with a
  // bogus bearer. The cause is a missing credential, not the endpoint's auth.
  // OMP exposes no credential provenance here, so the variable-name shape is
  // a heuristic: a literal all-caps key would be reported this way on 401/403.
  const unsetKeyVariable = await (async () => {
   const configKey = nativeProvider?.apiKey;
   if (!ownsEndpoint || !configKey || configKey.startsWith('!')) return undefined;
   if (!/^[A-Z][A-Z0-9_]+$/.test(configKey)) return undefined;
   // OMP's own resolver decides: an environment-backed name resolves away
   // from its literal text, an unset one stays literal.
   return (await resolveConfigValue(configKey)) === configKey ? configKey : undefined;
  })();
  const authHeaderName = protocol === 'messages' ? 'x-api-key' : protocol === 'generate-content' ? 'x-goog-api-key' : 'authorization';
  if (apiKey) {
   if (!headers.has(authHeaderName)) headers.set(authHeaderName, authHeaderName === 'authorization' ? `Bearer ${apiKey}` : apiKey);
  }
  const hasCredential = headers.has(authHeaderName);
  if (protocol === 'messages' && !headers.has('anthropic-version')) headers.set('anthropic-version', '2023-06-01');
  // A custom base URL may carry a query (`?api-version=`); the discovery path
  // appends to the pathname, so the query has to be reattached afterwards.
  const endpoint = new URL(baseUrl);
  const url = new URL(`${endpoint.origin}${endpoint.pathname.replace(/\/+$/, '')}/models`);
  url.search = endpoint.search;
  const models: ProviderModelDiscoveryResult['models'] = [];
  const seen = new Set<string>();
  const pages = new Set<string>();
  const signal = AbortSignal.timeout(15_000);
  while (true) {
   if (pages.has(url.href)) throw new Error('Invalid discovery pagination');
   pages.add(url.href);
   const response = await fetch(url, { headers, signal, redirect: 'error' });
   if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
     if (request.providerId && unsetKeyVariable) {
      throw new ProjectionError(
       422,
       'CREDENTIAL_UNAVAILABLE',
       `Provider ${request.providerId} has no credential: its models.yml apiKey names ${unsetKeyVariable}, which is not set. Set ${unsetKeyVariable} or save an API key.`,
      );
     }
     if (!hasCredential) {
      const envName = request.providerId ? getEnvApiKeyName(request.providerId) : undefined;
      throw new ProjectionError(
       422,
       'CREDENTIAL_UNAVAILABLE',
       request.providerId
        ? `No credential is available for ${request.providerId}${envName ? ` (save an API key or set ${envName})` : ''}.`
        : 'This endpoint requires an API key for model discovery.',
      );
     }
     if (request.providerId) {
      throw new ProjectionError(
       422,
       'CREDENTIAL_UNAVAILABLE',
       `Provider ${request.providerId} rejected the model discovery credential (HTTP ${response.status}).`,
      );
     }
    }
    throw new Error('Discovery request failed');
   }
   const payload = z.object({
    data: z.array(z.unknown()).optional(), models: z.array(z.unknown()).optional(),
    nextPageToken: z.string().optional(), has_more: z.boolean().optional(), last_id: z.string().optional()
   }).parse(await response.json());
   const rows = protocol === 'generate-content' ? payload.models : payload.data;
   if (!rows) throw new Error('Invalid model listing');
   for (const entry of rows) {
    const row = z.object({
     id: z.string().optional(), name: z.string().optional(), display_name: z.string().optional(),
     displayName: z.string().optional(),
     limit: z.object({
      context: z.number().int().positive().optional(), output: z.number().int().positive().optional()
     }).optional(),
     context_window: z.number().int().positive().optional(), contextWindow: z.number().int().positive().optional(),
     context_length: z.number().int().positive().optional(), max_input_tokens: z.number().int().positive().optional(),
     max_output_tokens: z.number().int().positive().optional(), max_completion_tokens: z.number().int().positive().optional(),
     maxOutputTokens: z.number().int().positive().optional(), inputTokenLimit: z.number().int().positive().optional(),
     outputTokenLimit: z.number().int().positive().optional()
    }).parse(entry);
    const modelId = protocol === 'generate-content' ? row.name?.replace(/^models\//, '') : row.id;
    if (!modelId) throw new Error('Invalid model identity');
    if (seen.has(modelId)) continue;
    seen.add(modelId);
    const contextWindow = row.limit?.context ?? row.context_window ?? row.contextWindow ?? row.context_length ?? row.max_input_tokens ?? row.inputTokenLimit;
    const maxOutputTokens = row.limit?.output ?? row.max_output_tokens ?? row.max_completion_tokens ?? row.maxOutputTokens ?? row.outputTokenLimit;
    const discoveredModel: ProviderModelDiscoveryResult['models'][number] = {
     modelId,
     name: row.displayName ?? row.display_name ?? row.name ?? modelId
    };
    if (contextWindow) discoveredModel.contextWindow = contextWindow;
    if (maxOutputTokens) discoveredModel.maxOutputTokens = maxOutputTokens;
    // One request stays one request: discovery carries the same offline
    // catalog hint auto-fill would return for this id.
    const catalog = catalogModelInfo(modelId, request.providerId);
    if (catalog) discoveredModel.catalog = catalog;
    models.push(discoveredModel);
   }
   if (protocol === 'generate-content' && payload.nextPageToken) url.searchParams.set('pageToken', payload.nextPageToken);
   else if (protocol === 'messages' && payload.has_more) {
    if (!payload.last_id) throw new Error('Invalid discovery pagination');
    url.searchParams.set('after_id', payload.last_id);
   } else break;
  }
  return ProviderModelDiscoveryResultSchema.parse({ models });
 } catch (error) {
  if (error instanceof ProjectionError) throw error;
  throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Provider model discovery failed');
 }
}
