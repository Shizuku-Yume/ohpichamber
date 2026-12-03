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
