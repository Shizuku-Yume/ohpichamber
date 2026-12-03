// The retired Auto model sentinel: provider `ohpichamber`, model `auto`. Auto
// model routing is deleted, so the sentinel names no real provider and never
// will — anywhere it survives (a stored default, a persisted session or manual
// selection, a remembered last-used model) it is no selection at all, and the
// default/fallback resolution applies instead. This is the single UI owner of
// that rule; every resolution and hydration path funnels through it.

export const isRetiredAutoSelection = (providerId: string | null | undefined, modelId: string | null | undefined): boolean =>
  providerId === "ohpichamber" && modelId === "auto";

// A parsed selector string (e.g. `ohpichamber/auto`) is the sentinel when both
// halves match. Accepts the already-split shape `parseModelSelector` returns.
export const isRetiredAutoSelector = (parsed: { providerId?: string | null; modelId?: string | null } | null | undefined): boolean =>
  isRetiredAutoSelection(parsed?.providerId, parsed?.modelId);

// Drops every entry whose value is the sentinel from a hydrated selection map,
// so a persisted Auto pick rehydrates as no selection. Returns the input map
// unchanged when nothing was dropped (identity, so callers can cheaply skip
// downstream work), else a new map.
export const dropRetiredAutoSelections = <K, V extends { providerId?: string | null; modelId?: string | null }>(
  map: Map<K, V>,
): Map<K, V> => {
  let dropped = false;
  const next = new Map<K, V>();
  for (const [key, value] of map) {
    if (isRetiredAutoSelector(value)) {
      dropped = true;
      continue;
    }
    next.set(key, value);
  }
  return dropped ? next : map;
};

// A single persisted selection value: the sentinel becomes null (no selection),
// anything else passes through.
export const dropRetiredAutoSelection = <V extends { providerId?: string | null; modelId?: string | null }>(
  value: V | null | undefined,
): V | null => (value && isRetiredAutoSelector(value) ? null : value ?? null);
