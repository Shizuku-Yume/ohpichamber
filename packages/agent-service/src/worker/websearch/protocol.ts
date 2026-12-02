import { z } from 'zod';
import { JsonValueSchema, WebSearchConfigStateSchema, WebSearchUpdateRequestSchema, WebSearchCredentialWriteRequestSchema, WebSearchCredentialDeleteRequestSchema, WebSearchMutationResultSchema } from '@ohpichamber/agent-contract';

const WebSearchSettingsChangeSchema = z.strictObject({
  id: z.string().min(1), entry: z.string().min(1).optional(), value: JsonValueSchema.nullable(),
});
export type WebSearchSettingsChange = z.infer<typeof WebSearchSettingsChangeSchema>;

export const WEB_SEARCH_SETTINGS_KEYS: readonly string[] = [
  'web_search.enabled',
  'providers.webSearchTimeoutSeconds',
  'modelRoles',
  'retry.fallbackChains',
  'exa.enabled',
  'exa.searchDelayMs',
  'searxng.endpoint',
  'searxng.categories',
  'searxng.engines',
  'searxng.language',
  'searxng.safesearch',
];
export const WEB_SEARCH_SETTINGS_ENTRIES = {
  modelRoles: ['web'],
  'retry.fallbackChains': ['web'],
} as const satisfies Record<string, readonly string[]>;

export const WebSearchOperationSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('read') }),
  z.strictObject({ type: z.literal('update'), request: WebSearchUpdateRequestSchema }),
  z.strictObject({ type: z.literal('credential.write'), request: WebSearchCredentialWriteRequestSchema }),
  z.strictObject({ type: z.literal('credential.delete'), request: WebSearchCredentialDeleteRequestSchema }),
  z.strictObject({ type: z.literal('apply'), changes: z.array(WebSearchSettingsChangeSchema).optional() }),
]);
export type WebSearchOperation = z.infer<typeof WebSearchOperationSchema>;
export const WebSearchResultSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('state'), state: WebSearchConfigStateSchema }),
  z.strictObject({
    type: z.literal('mutated'),
    result: WebSearchMutationResultSchema,
    applied: z.array(WebSearchSettingsChangeSchema).optional(),
  }),
  z.strictObject({ type: z.literal('applied') }),
  z.strictObject({
    type: z.literal('reload-required'),
    reason: z.string().min(1),
  }),
]);
export type WebSearchResult = z.infer<typeof WebSearchResultSchema>;
