import { z } from 'zod';
import { resolveHostToolEnablement } from '@ohpichamber/agent-contract';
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
  const enablement = resolveHostToolEnablement(
    settings,
    workflowAvailable === undefined ? {} : { workflowAvailable },
  );
  const policy = readEnterprisePolicy();
  const scriptWaitsEnabled = z.literal(true).safeParse(settings?.agentScriptWaitsEnabled).success;
  const scriptWaits = scriptWaitsEnabled && !(policy.enterpriseMode && !policy.allowScriptWaits);
  return { ...enablement, agentScriptWaitsEnabled: scriptWaits };
};
