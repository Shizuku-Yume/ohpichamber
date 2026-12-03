import { z } from 'zod';
import { resolveHostToolEnablement } from '@ohpichamber/agent-contract';
import type { HostToolEnablement } from '@ohpichamber/agent-contract';
import type { SettingsDocument } from '../settings/settings-helpers.js';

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
  const scriptWaits = z.literal(true).safeParse(settings?.agentScriptWaitsEnabled).success;
  return { ...enablement, agentScriptWaitsEnabled: scriptWaits };
};
