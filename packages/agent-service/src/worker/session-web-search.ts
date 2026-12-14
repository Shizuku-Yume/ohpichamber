import { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { applyValidatedSettingsChanges, handle as handleOmpSetting } from './catalog-settings.ts';
import {
  WEB_SEARCH_SETTINGS_ENTRIES, WEB_SEARCH_SETTINGS_KEYS, type WebSearchOperation, type WebSearchResult,
  type WebSearchSettingsChange,
} from './websearch/protocol.ts';
import { cfgRetryFallbackChains } from '@oh-my-pi/pi-coding-agent/session/settings';
import { z } from 'zod';
import {
  cfgExaEnabled, cfgExaSearchDelayMs, cfgSearxngCategories, cfgSearxngEndpoint, cfgSearxngEngines,
  cfgSearxngLanguage, cfgSearxngSafesearch,
} from '@oh-my-pi/pi-coding-agent/web/settings';
import { cfgWebSearchEnabled } from '@oh-my-pi/pi-coding-agent/tools/settings';
import { isDeepStrictEqual } from 'node:util';
import type { SessionRuntime } from './session-runtime.ts';

type SearchOwner = Pick<SessionRuntime, 'session' | 'authStorage'>;

const WEB_SEARCH_SETTINGS_ALLOWLIST: ReadonlySet<string> = new Set(WEB_SEARCH_SETTINGS_KEYS);

const LAYERED_READBACK_SETTING_IDS: ReadonlySet<string> = new Set([
  cfgSearxngEndpoint.id,
  cfgSearxngCategories.id,
  cfgSearxngEngines.id,
  cfgSearxngLanguage.id,
  cfgSearxngSafesearch.id,
]);

function retryFallbackChainEntries(settings: Settings): Record<string, string[]> {
  const chains: unknown = cfgRetryFallbackChains.get(settings);
  const parsed = z.record(z.string(), z.array(z.string())).safeParse(chains);
  return parsed.success ? parsed.data : {};
}

function verifyWebSearchChangeReadback(settings: Settings, change: WebSearchSettingsChange): boolean {
  if (change.entry !== undefined) {
    if (change.id === 'modelRoles') {
      const role = settings.getModelRole(change.entry);
      return change.value === null ? role === undefined : role === change.value;
    }
    const entry = retryFallbackChainEntries(settings)[change.entry];
    return isDeepStrictEqual(entry ?? null, change.value);
  }
  const setting = handleOmpSetting(change.id);
  const actual = LAYERED_READBACK_SETTING_IDS.has(change.id) || (change.id === cfgExaEnabled.id && change.value === null) || (change.id === cfgExaSearchDelayMs.id && change.value !== null)
    ? setting.layered(settings)
    : setting.get(settings);
  return isDeepStrictEqual(actual, change.value === null ? setting.default : change.value);
}

export async function applyWebSearchChanges(owner: SearchOwner, operation: Extract<WebSearchOperation, { type: 'apply' }>): Promise<WebSearchResult> {
  const settings = owner.session.settings;
  const changes = operation.changes;
  if (!changes) {
    return { type: 'reload-required', reason: 'The apply carried no settings changes; the session keeps its started Web Search values until restart' };
  }
  try {
    applyValidatedSettingsChanges(settings, changes, WEB_SEARCH_SETTINGS_ALLOWLIST, WEB_SEARCH_SETTINGS_ENTRIES);
  } catch (error) {
    return {
      type: 'reload-required',
      reason: `The replayed Web Search change was refused: ${error instanceof Error ? error.message : 'invalid change'}`,
    };
  }
  try { await settings.flush(); }
  catch {
    return { type: 'reload-required', reason: 'The replayed Web Search changes could not be flushed' };
  }
  await owner.authStorage.credentials.reload();
  await owner.session.reconcileBuiltinTools();
  try {
    for (const change of changes) {
      if (!verifyWebSearchChangeReadback(settings, change)) {
        return { type: 'reload-required', reason: `The session does not read the replayed value of ${change.id}; it governs the next session` };
      }
    }
  } catch {
    return { type: 'reload-required', reason: 'The replayed Web Search readback could not be verified; it governs the next session' };
  }
  const enabledChange = changes.find(change => change.id === cfgWebSearchEnabled.id);
  if (enabledChange && enabledChange.entry === undefined) {
    const enabled = cfgWebSearchEnabled.get(settings);
    if (owner.session.getEnabledToolNames().includes('web_search') !== enabled) {
      return { type: 'reload-required', reason: 'The reconciled tool set does not follow the replayed web_search.enabled; it governs the next session' };
    }
  }
  return { type: 'applied' };
}
