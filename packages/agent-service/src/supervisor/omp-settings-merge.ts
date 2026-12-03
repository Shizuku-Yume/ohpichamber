import type { JsonValue } from '@ohpichamber/agent-contract';

export function mergeOmpSettings(
  bootstrapSettings: Record<string, JsonValue> | undefined,
  workspaceSettings: Record<string, JsonValue> | undefined,
): Record<string, JsonValue> | undefined {
  if (workspaceSettings === undefined) return bootstrapSettings;
  return { ...bootstrapSettings, ...workspaceSettings };
}
