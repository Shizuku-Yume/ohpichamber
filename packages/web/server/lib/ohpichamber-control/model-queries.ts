import { formatModelRef } from '@ohpichamber/agent-contract';
import { z } from 'zod';
import { asNonEmptyString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';
import type { ControlInput } from './contracts.js';
import type { createControlScopes } from './control-scopes.js';
import { OhPiChamberControlError } from './error.js';
import type { OhPiChamberControlDependencies } from './service-types.js';

const PREFERENCE_BY_RANK = new Map<number, 'favorite' | 'recent'>([
  [2, 'favorite'],
  [1, 'recent'],
]);

const agentErrorSchema = z.object({
  detail: z.string().optional(),
  error: z.string().optional(),
});

const modelRefSchema = z.object({
  providerId: z.string().optional(),
  providerID: z.string().optional(),
  modelId: z.string().optional(),
  modelID: z.string().optional(),
});

const controlModelEntrySchema = z.looseObject({
  modelId: z.string(),
  provider: z.string().optional(),
  name: z.string().optional(),
  status: z.enum(['active', 'alpha', 'beta', 'deprecated']).nullable().optional(),
  variants: z.array(z.object({ variant: z.string() })).optional(),
});

const controlModelCatalogSchema = z.looseObject({
  models: z.array(controlModelEntrySchema),
});

const controlProviderCatalogSchema = z.looseObject({
  providers: z.array(z.looseObject({
    providerId: z.string(),
    name: z.string().optional(),
  })),
});

const modelRefKeyFromUnknown = (ref: JsonValue | undefined): string => {
  const parsed = modelRefSchema.safeParse(ref);
  if (!parsed.success) return 'undefined/undefined';
  return `${parsed.data.providerId ?? parsed.data.providerID}/${parsed.data.modelId ?? parsed.data.modelID}`;
};

type ModelQueryDependencies = Pick<OhPiChamberControlDependencies, 'service' | 'readSettingsFromDiskMigrated'>
  & Pick<ReturnType<typeof createControlScopes>, 'resolveWorkspaceFor'>;

export const createModelQueries = ({ service, readSettingsFromDiskMigrated, resolveWorkspaceFor }: ModelQueryDependencies) => {
  const agentRequest = async (pathname: string, init: RequestInit = {}): Promise<JsonValue> => {
    const headers = new Headers(init.headers);
    headers.set('accept', 'application/json');
    const response = await service.request(pathname, { ...init, headers });
    const rawBody = await response.json().catch(() => null);
    if (!response.ok) {
      const parsedError = agentErrorSchema.safeParse(rawBody);
      const message = parsedError.success
        ? (parsedError.data.detail || parsedError.data.error || 'Agent service request failed')
        : 'Agent service request failed';
      throw new OhPiChamberControlError(message, response.status);
    }
    return z.json().parse(rawBody);
  };

  const searchModels = async (
    input: ControlInput,
    contextSessionId: string | null | undefined,
    contextDirectory: ControlInput['directory'],
  ) => {
    const scope = await resolveWorkspaceFor(input, contextSessionId ?? '', asNonEmptyString(contextDirectory) ?? '');
    const workspaceId = asNonEmptyString(scope?.workspaceId);
    if (!workspaceId) throw new OhPiChamberControlError('Workspace scope is missing workspaceId', 500);
    const [rawModelCatalog, rawProviderCatalog, settings] = await Promise.all([
      agentRequest(`/api/agent/v1/workspaces/${encodeURIComponent(workspaceId)}/models`),
      agentRequest(`/api/agent/v1/workspaces/${encodeURIComponent(workspaceId)}/providers`),
      readSettingsFromDiskMigrated(),
    ]);
    const parsedModelCatalog = controlModelCatalogSchema.safeParse(rawModelCatalog);
    const parsedProviderCatalog = controlProviderCatalogSchema.safeParse(rawProviderCatalog);
    const providerNames = new Map(
      (parsedProviderCatalog.success ? parsedProviderCatalog.data.providers : [])
        .map((provider) => [provider.providerId, provider.name ?? provider.providerId]),
    );
    const refs = (value: JsonValue | undefined) => {
      const list = z.array(z.json()).safeParse(value);
      return new Set((list.success ? list.data : []).map(modelRefKeyFromUnknown));
    };
    const hidden = refs(z.json().optional().catch(undefined).parse(settings?.hiddenModels));
    const rank = new Map<string, number>([
      ...[...refs(z.json().optional().catch(undefined).parse(settings?.recentModels))].map((key): [string, number] => [key, 1]),
      ...[...refs(z.json().optional().catch(undefined).parse(settings?.favoriteModels))].map((key): [string, number] => [key, 2]),
    ]);
    const provider = asNonEmptyString(input.provider)?.toLowerCase();
    const terms = (asNonEmptyString(input.query) ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const models = (parsedModelCatalog.success ? parsedModelCatalog.data.models : [])
      .filter((model) => !hidden.has(modelRefKeyFromUnknown({ providerId: model.provider, modelId: model.modelId })))
      .filter((model) => {
        if (!provider) return true;
        const modelProvider = model.provider ?? '';
        return modelProvider.toLowerCase() === provider
          || providerNames.get(modelProvider)?.toLowerCase() === provider;
      })
      .filter((model) => {
        const text = `${modelRefKeyFromUnknown({ providerId: model.provider, modelId: model.modelId })} ${model.name ?? ''}`.toLowerCase();
        return terms.every((term) => text.includes(term));
      })
      .toSorted((left, right) => {
        const rightRank = rank.get(modelRefKeyFromUnknown({ providerId: right.provider, modelId: right.modelId })) ?? 0;
        const leftRank = rank.get(modelRefKeyFromUnknown({ providerId: left.provider, modelId: left.modelId })) ?? 0;
        if (rightRank !== leftRank) return rightRank - leftRank;
        const leftProvider = providerNames.get(left.provider ?? '') ?? left.provider ?? '';
        const rightProvider = providerNames.get(right.provider ?? '') ?? right.provider ?? '';
        return leftProvider.localeCompare(rightProvider) || (left.name ?? '').localeCompare(right.name ?? '');
      });
    const rawOffset = Number(input.offset);
    const rawLimit = Number(input.limit);
    const offset = Number.isSafeInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
    const limit = Number.isSafeInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 10;
    const page = models.slice(offset, offset + limit);
    return {
      workspaceId,
      models: page.map((model) => {
        const providerId = model.provider ?? '';
        const keyRank = rank.get(modelRefKeyFromUnknown({ providerId, modelId: model.modelId }));
        return {
          id: formatModelRef({ provider: providerId, modelId: model.modelId }),
          name: model.name ?? model.modelId,
          provider: providerNames.get(providerId) ?? providerId,
          preference: keyRank !== undefined ? PREFERENCE_BY_RANK.get(keyRank) : undefined,
          status: model.status ?? null,
          variants: (model.variants ?? []).map((variant) => variant.variant),
        };
      }),
      total: models.length,
      next: offset + limit < models.length ? offset + limit : null,
    };
  };

  const models = async (
    input: ControlInput,
    contextSessionId: string | null | undefined,
    contextDirectory: ControlInput['directory'],
  ) => {
    const scope = await resolveWorkspaceFor(input, contextSessionId ?? '', asNonEmptyString(contextDirectory) ?? '');
    const workspaceId = asNonEmptyString(scope?.workspaceId);
    if (!workspaceId) throw new OhPiChamberControlError('Workspace scope is missing workspaceId', 500);
    const [modelCatalog, providerCatalog] = await Promise.all([
      agentRequest(`/api/agent/v1/workspaces/${encodeURIComponent(workspaceId)}/models`),
      agentRequest(`/api/agent/v1/workspaces/${encodeURIComponent(workspaceId)}/providers`),
    ]);
    const parsedModels = controlModelCatalogSchema.safeParse(modelCatalog);
    const parsedProviders = controlProviderCatalogSchema.safeParse(providerCatalog);
    return {
      workspaceId,
      models: parsedModels.success ? parsedModels.data.models : modelCatalog,
      providers: parsedProviders.success ? parsedProviders.data.providers : providerCatalog,
    };
  };

  return { models, searchModels };
};
