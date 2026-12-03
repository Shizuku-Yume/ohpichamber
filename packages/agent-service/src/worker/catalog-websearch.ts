import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { withFileLock } from '@oh-my-pi/pi-utils/file-lock';
import { modelKind } from '@oh-my-pi/pi-catalog/types';
import { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { roleCandidatePool } from '@oh-my-pi/pi-coding-agent/config/model-roles';
import { getGroundedSearchProvider, getSearchProvider, type SearchProvider } from '@oh-my-pi/pi-coding-agent/web/search/provider';
import { resolveModelRoleValue, resolveRoleChain, formatModelStringWithRouting as selector } from '@oh-my-pi/pi-coding-agent/config/model-resolver';
import { cfgWebSearchEnabled } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { cfgModelRoles } from '@oh-my-pi/pi-coding-agent/config/model-settings';
import { cfgProvidersWebSearchTimeoutSeconds, cfgRetryFallbackChains } from '@oh-my-pi/pi-coding-agent/session/settings';
import { cfgExaEnabled, cfgExaSearchDelayMs, cfgSearxngCategories, cfgSearxngEndpoint, cfgSearxngEngines, cfgSearxngLanguage, cfgSearxngSafesearch } from '@oh-my-pi/pi-coding-agent/web/settings';
import { CounterSchema, WebSearchConfigStateSchema, WebSearchMutationResultSchema, WebSearchProviderEntrySchema, WebSearchProviderOptionsSchema, type WebSearchConfigState, type WebSearchProviderEntry, type WebSearchProviderOptions } from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import type { NativeWorkerRuntime } from './native-runtime.ts';
import { WebSearchOperationSchema, type WebSearchOperation, type WebSearchResult, type WebSearchSettingsChange } from './websearch/protocol.ts';

import type { NativeCatalogModel } from './catalog-models.ts';
type SearchModel = NativeCatalogModel;

// Credential owners below mirror the pinned transports' keys.resolver calls, not engine discovery.
const engineCredentialOwners = {
  brave: 'brave', exa: 'exa', firecrawl: 'firecrawl', jina: 'jina', kagi: 'kagi', kimi: 'kimi-code',
  ollama: 'ollama-cloud', parallel: 'parallel', perplexity: 'perplexity', synthetic: 'synthetic',
  tavily: 'tavily', tinyfish: 'tinyfish', zai: 'zai',
};
const optionalCredentialEngines = ['exa', 'firecrawl', 'parallel', 'perplexity'];
function providerOptions(model: SearchModel, settings: Settings): WebSearchProviderOptions | undefined {
  if (model.id === 'exa') return WebSearchProviderOptionsSchema.parse({ exa: { enabled: cfgExaEnabled.get(settings) } });
  if (model.id === 'searxng') {
    const language = cfgSearxngLanguage.get(settings);
    const safesearch = cfgSearxngSafesearch.get(settings);
    if (language === undefined && safesearch === undefined) return undefined;
    return WebSearchProviderOptionsSchema.parse({
      searxng: Object.assign({},
        language !== undefined ? { language } : {}, safesearch !== undefined ? { safesearch } : {})
    });
  }
  return undefined;
}
function applyProviderOptions(settings: Settings, options: WebSearchProviderOptions): void {
  if (options.exa?.enabled !== undefined) {
    if (options.exa.enabled === null) cfgExaEnabled.unset(settings);
    else cfgExaEnabled.set(settings, options.exa.enabled);
  }
  if (options.searxng?.language !== undefined) {
    if (options.searxng.language === null) cfgSearxngLanguage.unset(settings);
    else cfgSearxngLanguage.set(settings, options.searxng.language);
  }
  if (options.searxng?.safesearch !== undefined) {
    if (options.searxng.safesearch === null) cfgSearxngSafesearch.unset(settings);
    else cfgSearxngSafesearch.set(settings, options.searxng.safesearch);
  }
}

function providerOptionChanges(options: WebSearchProviderOptions): WebSearchSettingsChange[] {
  const changes: WebSearchSettingsChange[] = [];
  if (options.exa?.enabled !== undefined) changes.push({ id: cfgExaEnabled.id, value: options.exa.enabled });
  if (options.searxng?.language !== undefined) changes.push({ id: cfgSearxngLanguage.id, value: options.searxng.language });
  if (options.searxng?.safesearch !== undefined) changes.push({ id: cfgSearxngSafesearch.id, value: options.searxng.safesearch });
  return changes;
}

function providerFor(model: SearchModel): Promise<SearchProvider | undefined> {
  if (modelKind(model) === 'search') return model.id === 'hosted' ? Promise.resolve(undefined) : getSearchProvider(model.id);
  return model.webSearch ? getGroundedSearchProvider(model.webSearch) : Promise.resolve(undefined);
}

function webPrimaryRoleLookup(settings: Settings, primary: string | null) {
  return { getModelRole: (role: string) => role === 'web' ? primary ?? undefined : settings.getModelRole(role) };
}

function resolveWebSelector(
  value: string, settings: Settings, pool: SearchModel[], roleLookup?: ReturnType<typeof webPrimaryRoleLookup>,
): string | undefined {
  const model = resolveModelRoleValue(value, pool, { settings, roleLookup }).model;
  return model ? selector(model) : undefined;
}

function projectFallbackProviders(
  chain: string[], primary: string | null, resolve: (value: string) => string | undefined,
): string[] {
  const ids = new Set<string>();
  for (const value of chain) {
    const id = resolve(value);
    if (id !== undefined && id !== primary) ids.add(id);
  }
  return [...ids];
}

// The client edits projected provider IDs. Move their native selectors, not
// canonical IDs, and leave selectors with no editable row in the chain.
function editFallbackSelectors(
  chain: string[] | undefined, visible: string[], requested: string[], resolve: (value: string) => string | undefined,
): string[] {
  if (!chain) return requested;
  if (visible.length === requested.length && visible.every((id, i) => id === requested[i])) return chain;
  const editable = new Set([...visible, ...requested]);
  const groups = new Map<string, string[]>();
  const ids = chain.map(value => {
    const id = resolve(value);
    if (!id || !editable.has(id)) return undefined;
    const group = groups.get(id);
    if (group) group.push(value);
    else groups.set(id, [value]);
    return id;
  });
  const replacements = requested.map(id => groups.get(id) ?? [id]);
  const seen = new Set<string>();
  const result = chain.flatMap((value, i) => {
    const id = ids[i];
    if (!id) return [value];
    if (seen.has(id)) return [];
    seen.add(id);
    return replacements.shift() ?? [];
  });
  return result.concat(replacements.flat());
}

function preserveFallbacksAcrossPrimaryChange(
  chain: string[], requested: Set<string>, nextPrimary: string | null, settings: Settings, pool: SearchModel[],
): string[] {
  const nextRoles = webPrimaryRoleLookup(settings, nextPrimary);
  return chain.map(value => {
    const current = resolveModelRoleValue(value, pool, { settings });
    if (!current.model) return value;
    const id = selector(current.model);
    if (!requested.has(id)) return value;
    if (resolveWebSelector(value, settings, pool, nextRoles) === id) return value;
    const pinned = current.explicitThinkingLevel && current.thinkingLevel ? `${id}:${current.thinkingLevel}` : id;
    const patterns = value.split(',');
    const match = patterns.findIndex(pattern => resolveWebSelector(pattern, settings, pool) === id);
    if (match < 0) return value;
    const earlier = patterns.slice(0, match).findIndex(pattern => resolveWebSelector(pattern, settings, pool, nextRoles) !== undefined);
    if (earlier >= 0) {
      patterns.splice(match, 1);
      patterns.splice(earlier, 0, pinned);
      return patterns.map(pattern => pattern.trim()).join(', ');
    }
    patterns[match] = patterns[match].replace(patterns[match].trim(), () => pinned);
    return patterns.join(',');
  });
}

export type NativeWebSearchRuntime = Pick<NativeWorkerRuntime, 'authStorage' | 'modelRegistry' | 'settings'>;
export class NativeWebSearch {
  private readonly revisionPath: string;
  private failed = false;
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly runtime: NativeWebSearchRuntime, private readonly workspaceId: string) {
    this.revisionPath = join(realpathSync(runtime.settings.getAgentDir()), 'ohpichamber-web-search-revision');
  }

  get requiresRestart(): boolean { return this.failed; }

  operation(input: WebSearchOperation): Promise<WebSearchResult> {
    const operation = WebSearchOperationSchema.parse(input);
    const task = this.tail.then(() => this.execute(operation));
    this.tail = task.then(() => undefined, () => undefined);
    return task;
  }

  private async execute(operation: WebSearchOperation): Promise<WebSearchResult> {
    if (operation.type === 'read') return { type: 'state', state: await this.read() };
    if (operation.type === 'apply') {
      if (this.failed) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native search settings require a fresh worker');
      await this.reload();
      return { type: 'applied' };
    }
    if (this.failed) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native search settings require a fresh worker');
    await mkdir(this.runtime.settings.getAgentDir(), { recursive: true, mode: 0o700 });
    return withFileLock(this.revisionPath, async () => {
      await this.reload();
      const before = await this.readCurrent(this.runtime.settings);
      if (before.revision !== operation.request.expectedRevision) throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Web search configuration revision changed');
      const options: WebSearchProviderOptions = operation.type === 'update' ? operation.request.providerOptions ?? {} : {};
      let fallbackSelectors: string[] | undefined;
      let writeFallbacks = false;
      if (operation.type === 'update') {
        const request = operation.request;
        const blockedSources = ['project', 'overlay', 'env', 'runtime'];
        const projectRetry = this.runtime.settings.getProjectSettings().retry;
        const fallbacksBlocked = blockedSources.includes(cfgRetryFallbackChains.provenance(this.runtime.settings)) ||
          (projectRetry && typeof projectRetry === 'object' && Object.hasOwn(projectRetry, 'fallbackChains'));
        const requestedFallbacks = request.fallbackProviderIds;
        const echoesBlockedFallbacks = fallbacksBlocked && request.selectedProviderId !== undefined &&
          Array.isArray(requestedFallbacks) && isDeepStrictEqual(requestedFallbacks,
            before.fallbackProviderIds.filter(id => id !== request.selectedProviderId));
        writeFallbacks = requestedFallbacks !== undefined && !echoesBlockedFallbacks;
        if ((request.enabled !== undefined && blockedSources.includes(cfgWebSearchEnabled.provenance(this.runtime.settings)))
          || (request.timeoutSeconds !== undefined && blockedSources.includes(cfgProvidersWebSearchTimeoutSeconds.provenance(this.runtime.settings)))
          || (request.selectedProviderId !== undefined && blockedSources.includes(this.runtime.settings.getModelRoleProvenance('web')))
          || (writeFallbacks && fallbacksBlocked)
          || (request.providerSearchDelayMs !== undefined && blockedSources.includes(cfgExaSearchDelayMs.provenance(this.runtime.settings)))
          || (request.providerEndpoint !== undefined && blockedSources.includes(cfgSearxngEndpoint.provenance(this.runtime.settings)))
          || (request.providerCategories !== undefined && blockedSources.includes(cfgSearxngCategories.provenance(this.runtime.settings)))
          || (request.providerEngines !== undefined && blockedSources.includes(cfgSearxngEngines.provenance(this.runtime.settings)))
          || (options.exa?.enabled !== undefined && blockedSources.includes(cfgExaEnabled.provenance(this.runtime.settings)))
          || (options.searxng?.language !== undefined && blockedSources.includes(cfgSearxngLanguage.provenance(this.runtime.settings)))
          || (options.searxng?.safesearch !== undefined && blockedSources.includes(cfgSearxngSafesearch.provenance(this.runtime.settings)))) {
          throw new ProjectionError(409, 'CATALOG_CONFLICT', 'A higher-priority native settings source owns the requested value');
        }
        const selected = request.selectedProviderId === undefined ? before.selectedProviderId : request.selectedProviderId;
        const fallbacks = request.fallbackProviderIds === null ? [] : request.fallbackProviderIds ?? before.fallbackProviderIds;
        if (selected && fallbacks.includes(selected)) throw new ProjectionError(400, 'INVALID_REQUEST', 'Primary search model cannot also be a fallback');
        // Native execution still accepts grounded chat transports, and a legacy
        // setting may name one even though the catalog exposes search engines
        // only. Validate against the native web-role pool plus the authoritative
        // current chain so non-selection updates preserve those settings.
        const pool = roleCandidatePool('web', this.runtime.settings, this.runtime.modelRegistry);
        const selectorPool = new Set(pool.map(candidate => selector(candidate)));
        const configuredChain = cfgRetryFallbackChains.get(this.runtime.settings).web;
        const configuredPrimary = this.runtime.settings.getModelRole('web');
        if (echoesBlockedFallbacks && configuredChain && request.selectedProviderId !== undefined && request.selectedProviderId !== configuredPrimary) {
          const nextRoles = webPrimaryRoleLookup(this.runtime.settings, request.selectedProviderId);
          const resolveNext = (value: string) => resolveWebSelector(value, this.runtime.settings, pool, nextRoles);
          const primary = request.selectedProviderId;
          const projected = projectFallbackProviders(
            configuredChain,
            primary === null ? null : resolveNext(primary) ?? primary,
            resolveNext,
          );
          // The previous primary was hidden from the old projection and can
          // reappear without changing any of the visible fallback choices.
          if (!isDeepStrictEqual(projected.filter(id => id !== before.selectedProviderId), fallbacks)) {
            throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Changing the primary would change a read-only native fallback chain');
          }
        }
        if (configuredPrimary) selectorPool.add(configuredPrimary);
        for (const id of configuredChain ?? []) selectorPool.add(id);
        if (before.selectedProviderId) selectorPool.add(before.selectedProviderId);
        for (const id of before.fallbackProviderIds) selectorPool.add(id);
        for (const id of [...(selected ? [selected] : []), ...fallbacks]) {
          if (!selectorPool.has(id)) throw new ProjectionError(400, 'INVALID_REQUEST', 'Unknown native web search model selector');
        }
        if (writeFallbacks && Array.isArray(requestedFallbacks)) {
          // A retained fallback can depend on @web (possibly through another
          // role). Pin only selectors that would follow the new primary.
          const chain = configuredChain && request.selectedProviderId !== undefined && request.selectedProviderId !== configuredPrimary
            ? preserveFallbacksAcrossPrimaryChange(configuredChain, new Set(fallbacks), request.selectedProviderId, this.runtime.settings, pool)
            : configuredChain;
          fallbackSelectors = editFallbackSelectors(chain, before.fallbackProviderIds, fallbacks,
            value => resolveWebSelector(value, this.runtime.settings, pool));
        }
        for (const providerId of Object.keys(options)) {
          if (!before.providers.some(provider => provider.providerId === `web/${providerId}`)) throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'Provider options require an available native provider');
        }
      } else {
        const provider = before.providers.find(entry => entry.providerId === operation.request.providerId);
        if (!provider?.credentialWritable) throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'Search model credentials are managed by its native provider');
      }
      // Reserve durably before either native store is touched. Failed writes consume the CAS token.
      const revision = CounterSchema.parse((BigInt(before.revision) + 1n).toString());
      try { await this.persistRevision(revision); }
      catch { return { type: 'mutated', result: WebSearchMutationResultSchema.parse({ state: before, status: 'failed', persistence: 'failed', workers: [] }) }; }
      const applied: WebSearchSettingsChange[] = [];
      try {
        if (operation.type === 'update') {
          const request = operation.request;
          if (request.enabled !== undefined) {
            cfgWebSearchEnabled.set(this.runtime.settings, request.enabled);
            applied.push({ id: cfgWebSearchEnabled.id, value: request.enabled });
          }
          if (request.timeoutSeconds !== undefined) {
            cfgProvidersWebSearchTimeoutSeconds.set(this.runtime.settings, request.timeoutSeconds);
            applied.push({ id: cfgProvidersWebSearchTimeoutSeconds.id, value: request.timeoutSeconds });
          }
          if (request.selectedProviderId !== undefined) {
            this.runtime.settings.setModelRole('web', request.selectedProviderId ?? undefined);
            applied.push({ id: cfgModelRoles.id, entry: 'web', value: request.selectedProviderId });
          }
          if (writeFallbacks) {
            cfgRetryFallbackChains.setEntry(this.runtime.settings, 'web', fallbackSelectors);
            applied.push({ id: cfgRetryFallbackChains.id, entry: 'web', value: fallbackSelectors ?? null });
          }
          if (request.providerSearchDelayMs !== undefined) {
            if (request.providerSearchDelayMs === null) cfgExaSearchDelayMs.unset(this.runtime.settings);
            else cfgExaSearchDelayMs.set(this.runtime.settings, request.providerSearchDelayMs);
            applied.push({ id: cfgExaSearchDelayMs.id, value: request.providerSearchDelayMs });
          }
          if (request.providerEndpoint !== undefined) {
            if (request.providerEndpoint === null) cfgSearxngEndpoint.unset(this.runtime.settings);
            else cfgSearxngEndpoint.set(this.runtime.settings, request.providerEndpoint);
            applied.push({ id: cfgSearxngEndpoint.id, value: request.providerEndpoint });
          }
          if (request.providerCategories !== undefined) {
            if (request.providerCategories === null) cfgSearxngCategories.unset(this.runtime.settings);
            else cfgSearxngCategories.set(this.runtime.settings, request.providerCategories);
            applied.push({ id: cfgSearxngCategories.id, value: request.providerCategories });
          }
          if (request.providerEngines !== undefined) {
            if (request.providerEngines === null) cfgSearxngEngines.unset(this.runtime.settings);
            else cfgSearxngEngines.set(this.runtime.settings, request.providerEngines);
            applied.push({ id: cfgSearxngEngines.id, value: request.providerEngines });
          }
          applyProviderOptions(this.runtime.settings, options);
          applied.push(...providerOptionChanges(options));
          await this.runtime.settings.flush();
        } else {
          const nativeModel = this.runtime.modelRegistry.getAll('all').find(model => selector(model) === operation.request.providerId);
          const providerId = nativeModel ? Object.entries(engineCredentialOwners).find(([engine]) => engine === nativeModel.id)?.[1] : undefined;
          if (!providerId) throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'Search credential ownership is unavailable');
          if (operation.type === 'credential.write') await this.runtime.authStorage.credentials.set(providerId, { type: 'api_key', key: operation.request.apiKey, source: 'login' });
          else await this.runtime.authStorage.credentials.remove(providerId);
        }
      } catch {
        // SDK keeps failed writes pending; quarantine this worker rather than allowing later replay.
        this.failed = true;
        this.runtime.settings.cancelPendingSaves();
        return { type: 'mutated', result: WebSearchMutationResultSchema.parse({ state: await this.read(), status: 'failed', persistence: 'failed', workers: [] }) };
      }
      await this.reload();
      return {
        type: 'mutated',
        result: WebSearchMutationResultSchema.parse({ state: await this.readCurrent(this.runtime.settings), status: 'applied', persistence: 'persisted', workers: [] }),
        applied,
      };
    });
  }

  private async reload(): Promise<void> {
    await this.runtime.settings.reloadFromDisk();
    await this.runtime.authStorage.credentials.reload();
    await this.runtime.modelRegistry.refresh('offline');
  }

  private async read(): Promise<WebSearchConfigState> {
    if (!this.failed) { await this.reload(); return this.readCurrent(this.runtime.settings); }
    const committed = await Settings.loadIsolated({ cwd: this.runtime.settings.getCwd(), agentDir: this.runtime.settings.getAgentDir() });
    try { await this.runtime.authStorage.credentials.reload(); return await this.readCurrent(committed); }
    finally { committed.cancelPendingSaves(); }
  }

  private async readCurrent(settings: Settings): Promise<WebSearchConfigState> {
    // Availability belongs to the live native registry and credentials; the
    // passed settings supply projected values and the role chain, including
    // the committed-settings path used after a failed native write.
    const models = this.runtime.modelRegistry.getAvailable('search');
    const providers: WebSearchProviderEntry[] = await Promise.all(models.map(async model => {
      const provider = await providerFor(model);
      const engine = modelKind(model) === 'search' && model.provider === 'web' && model.id !== 'hosted';
      const credentialOwner = engine ? Object.entries(engineCredentialOwners).find(([id]) => id === model.id)?.[1] : undefined;
      const credentialConfigured = credentialOwner !== undefined && this.runtime.authStorage.credentials.has(credentialOwner);
      const providerSettings = model.id === 'searxng'
        ? { endpoint: cfgSearxngEndpoint.get(settings), categories: cfgSearxngCategories.get(settings), engines: cfgSearxngEngines.get(settings) }
        : model.id === 'exa' ? { searchDelayMs: cfgExaSearchDelayMs.get(settings) } : {};
      const options = providerOptions(model, settings);
      return WebSearchProviderEntrySchema.parse(Object.assign({
        providerId: selector(model), name: model.name, configured: provider ? await provider.isExplicitlyAvailable(this.runtime.authStorage, model) : false,
        credentialConfigured, requiresCredential: engine ? credentialOwner !== undefined && !optionalCredentialEngines.includes(model.id) : model.id !== 'hosted',
        isSelfHosted: engine && model.id === 'searxng', credentialWritable: credentialOwner !== undefined, ...providerSettings
      }, options ? { options } : {}));
    }));
    // The fallback list is the order the user set. `retry.fallbackChains.web`
    // stores that order verbatim, so display it as written; only an unset chain
    // falls back to the effective role chain. Deriving the order from the chain
    // would let the implicit `@web` primary (the first default entry when no
    // primary is selected) jump back in front of a reordered list, so a saved
    // reorder looked like it did nothing.
    const pool = roleCandidatePool('web', settings, this.runtime.modelRegistry);
    const resolveSelector = (value: string) => resolveWebSelector(value, settings, pool);
    const configuredPrimary = settings.getModelRole('web')?.trim() || null;
    // A configured primary that resolves to no model stays named as configured:
    // the page then reports it as missing instead of promoting a fallback.
    const primary = configuredPrimary === null ? null : resolveSelector(configuredPrimary) ?? configuredPrimary;
    const configuredChain = cfgRetryFallbackChains.get(settings).web;
    const ordered = Array.isArray(configuredChain)
      ? configuredChain
      : resolveRoleChain('web', settings, pool).map(candidate => selector(candidate.model));
    const fallback = projectFallbackProviders(ordered, primary, resolveSelector);
    return WebSearchConfigStateSchema.parse({
      workspaceId: this.workspaceId, revision: await this.revision(), enabled: cfgWebSearchEnabled.get(settings), selectedProviderId: primary,
      fallbackProviderIds: fallback, timeoutSeconds: cfgProvidersWebSearchTimeoutSeconds.get(settings), providers
    });
  }

  private async revision(): Promise<string> {
    try { return CounterSchema.parse((await readFile(this.revisionPath, 'utf8')).trim()); }
    catch (error) { if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return '0'; throw error; }
  }

  private async persistRevision(revision: string): Promise<void> {
    const temporary = `${this.revisionPath}.${randomUUID()}.tmp`;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(revision); await file.sync(); } finally { await file.close(); }
      await rename(temporary, this.revisionPath);
    } finally { try { await unlink(temporary); } catch { /* the rename already consumed the temporary file */ } }
  }
}
