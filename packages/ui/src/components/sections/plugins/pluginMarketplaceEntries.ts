import type { InstalledPluginEntry, MarketplaceEntry, PluginUpdateCheckEntry } from '@ohpichamber/agent-contract';

/** Native scopes (`user`/`project`) and contract scopes (`global`/`workspace`) name the same install. */
export const updateFor = (
  updates: readonly PluginUpdateCheckEntry[],
  plugin: InstalledPluginEntry,
): PluginUpdateCheckEntry | undefined => {
  if (plugin.target.kind !== 'marketplace') return undefined;
  const target = plugin.target;
  const nativeScope = plugin.scope === 'global' ? 'user' : 'project';
  return updates.find((update): update is PluginUpdateCheckEntry => update.target.kind === 'marketplace'
    && update.target.name === target.name && update.target.marketplace === target.marketplace
    && update.target.scope === nativeScope);
};

export const marketplaceEntryFor = (marketplace: readonly MarketplaceEntry[], plugin: InstalledPluginEntry): MarketplaceEntry | undefined => {
  if (plugin.target.kind !== 'marketplace') return undefined;
  const target = plugin.target;
  return marketplace.find(entry => entry.name === target.name && entry.marketplace === target.marketplace);
};
