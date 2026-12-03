import { JsonObjectSchema, resolveHostToolEnablement } from '@ohpichamber/agent-contract';
import type { HostToolEnablement } from '@ohpichamber/agent-contract';
import type { SettingsDocument } from '../settings/settings-helpers.js';
import { readEnterprisePolicy } from '../enterprise-mode.js';

export interface ResolvedHostTools extends HostToolEnablement {
  agentScriptWaitsEnabled: boolean;
}

export const resolveHostToolsFromSettings = (
  settings: SettingsDocument | null | undefined,
  { workflowAvailable }: { workflowAvailable?: boolean } = {},
): ResolvedHostTools => {
  const parsed = JsonObjectSchema.safeParse(settings ?? null);
  const enablement = resolveHostToolEnablement(
    parsed.success ? parsed.data : null,
    workflowAvailable === undefined ? {} : { workflowAvailable },
  );
  const policy = readEnterprisePolicy();
  const scriptWaits = settings?.agentScriptWaitsEnabled === true && !(policy.enterpriseMode && !policy.allowScriptWaits);
  return { ...enablement, agentScriptWaitsEnabled: scriptWaits };
};
