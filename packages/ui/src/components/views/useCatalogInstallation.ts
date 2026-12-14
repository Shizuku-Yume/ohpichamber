import React from 'react';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { canonicalClient } from '@/api/canonicalClient';
import { resolveMcpDirectory, useMcpConfigStore, type McpMutationResult } from '@/stores/useMcpConfigStore';
import { useMcpStore } from '@/stores/useMcpStore';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { useUIStore } from '@/stores/useUIStore';
import type { MCPServerConfig } from '@ohpichamber/agent-contract';
import { problemMessage } from '@/lib/problemMessage';
import {
  catalogEntryHasAllInputs,
  catalogMcpComponent,
  interpolateCatalogTokens,
  type CatalogComponent,
  type CatalogEntry,
  type CatalogMcpComponent,
} from '@/lib/integrations-catalog/registry';
import { skillReportedName, type CatalogInventory } from './useCatalogInventory';

type ConfirmRequest = { kind: 'uninstall'; entry: CatalogEntry };

/**
 * The catalog's server in the canonical workspace config: one `MCPServerConfig`
 * without secrets. A token becomes a credential reference after the config
 * exists, because the reference is written against the persisted revision.
 */
const buildCatalogMcpConfig = (
  entry: CatalogEntry,
  component: CatalogMcpComponent,
  values: Record<string, string>,
  scope: 'project' | 'user' = 'project',
): MCPServerConfig => {
  if (component.remote) {
    return {
      serverId: entry.id,
      label: entry.name,
      enabled: true,
      scope,
      transport: { type: 'http', url: interpolateCatalogTokens(component.remote.url, values) },
    };
  }
  const command = (component.local?.command ?? []).map((part) => interpolateCatalogTokens(part, values));
  const [executable, ...args] = command;
  if (!executable) throw new Error(`The ${entry.name} entry has no command.`);
  return { serverId: entry.id, label: entry.name, enabled: true, scope, transport: { type: 'stdio', command: executable, args } };
};

function useCatalogFields() {
  const [inputValues, setInputValues] = React.useState<Record<string, Record<string, string>>>({});
  const [tokenValues, setTokenValues] = React.useState<Record<string, string>>({});
  /** Secrets for a local server's `envInputs`, keyed by entry and then input. */
  const [envValues, setEnvValues] = React.useState<Record<string, Record<string, string>>>({});

  const readInput = React.useCallback((entry: CatalogEntry, inputId: string): string => {
    const input = entry.inputs?.find((candidate) => candidate.id === inputId);
    return inputValues[entry.id]?.[inputId] ?? input?.defaultValue ?? '';
  }, [inputValues]);

  const setInputValue = React.useCallback((entryId: string, inputId: string, value: string) => {
    setInputValues((prev) => ({ ...prev, [entryId]: { ...prev[entryId], [inputId]: value } }));
  }, []);

  const readToken = React.useCallback((entry: CatalogEntry): string => tokenValues[entry.id] ?? '', [tokenValues]);
  const setTokenValue = (entryId: string, value: string) => setTokenValues((prev) => ({ ...prev, [entryId]: value }));

  const readEnvValue = React.useCallback((entry: CatalogEntry, envInputId: string): string =>
    envValues[entry.id]?.[envInputId] ?? '', [envValues]);
  const setEnvValue = React.useCallback((entryId: string, envInputId: string, value: string) => {
    setEnvValues((prev) => ({ ...prev, [entryId]: { ...prev[entryId], [envInputId]: value } }));
  }, []);
  /** The entry's `envInputs` values that were filled in, trimmed, as env name → secret. */
  const readFilledEnvValues = React.useCallback((entry: CatalogEntry, mcp: CatalogMcpComponent): Array<{ envName: string; value: string }> =>
    (mcp.local?.envInputs ?? []).flatMap((input) => {
      const value = readEnvValue(entry, input.id).trim();
      return value === '' ? [] : [{ envName: input.envName, value }];
    }), [readEnvValue]);

  const canInstallEntry = (entry: CatalogEntry): boolean => {
    const mcp = catalogMcpComponent(entry);
    if (!mcp) return true;
    const envComplete = (mcp.local?.envInputs ?? []).every((input) => !input.required || readEnvValue(entry, input.id).trim() !== '');
    if (!envComplete) return false;
    if (mcp.auth === 'token') {
      const token = readToken(entry);
      return token.trim() !== '' || mcp.remote?.tokenOptional === true;
    }
    return catalogEntryHasAllInputs(entry, Object.fromEntries((entry.inputs ?? []).map((input) => [input.id, readInput(entry, input.id)])));
  };

  return {
    readInput, setInputValue, readToken, setTokenValue, readEnvValue, setEnvValue,
    readFilledEnvValues, canInstallEntry,
  };
}

export function useCatalogInstallation(
  inventory: CatalogInventory,
  showEntry: (id: string, startAuth?: boolean) => void,
) {
  const { t } = useI18n();
  const { currentDirectory, settingsDirectory, hasSelectedProject, skills, mcpServers, isMcpInstalled, isSkillInstalled } = inventory;
  const fields = useCatalogFields();
  const { readInput, readToken, readFilledEnvValues, canInstallEntry } = fields;
  const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
  const setSettingsPage = useUIStore((state) => state.setSettingsPage);
  const createMcp = useMcpConfigStore((state) => state.createMcp);
  const updateMcp = useMcpConfigStore((state) => state.updateMcp);
  const deleteMcp = useMcpConfigStore((state) => state.deleteMcp);
  const refreshMcpStatus = useMcpStore((state) => state.refresh);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<ConfirmRequest | null>(null);
  const [scopeDialogState, setScopeDialogState] = React.useState<{ entry: CatalogEntry; component?: CatalogComponent } | null>(null);
  const [selectedScope, setSelectedScope] = React.useState<'project' | 'user'>('project');

  /**
   * Writes the entry's token as a workspace credential and references it from
   * the server's transport. The credential write advances the persisted
   * revision, so the config is reread before the reference is saved.
   */
  const attachMcpToken = React.useCallback(async (
    entry: CatalogEntry,
    component: CatalogMcpComponent,
    token: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    const header = component.remote?.tokenHeader;
    const value = token.trim();
    if (!header || value === '') return { ok: true };
    const workspace = await canonicalClient.resolveWorkspace(resolveMcpDirectory(settingsDirectory));
    const configuration = await canonicalClient.getWorkspaceMcpConfig(workspace.workspaceId);
    const credential = await canonicalClient.writeWorkspaceMcpCredential(workspace.workspaceId, entry.id, {
      persistedRevision: configuration.persistedRevision,
      value,
    });
    await useMcpConfigStore.getState().loadMcpConfigs({ directory: settingsDirectory, force: true });
    const server = useMcpConfigStore.getState().getMcpByName(entry.id, settingsDirectory);
    if (!server || server.transport.type === 'stdio') return { ok: false, error: entry.name };
    const transport: MCPServerConfig['transport'] = header.name.toLowerCase() === 'authorization'
      ? { ...server.transport, credentialRef: credential.credentialRef }
      : { ...server.transport, headerCredentialRefs: { ...server.transport.headerCredentialRefs, [header.name]: credential.credentialRef } };
    const updated = await useMcpConfigStore.getState().updateMcp(entry.id, { transport }, settingsDirectory);
    return updated.ok ? { ok: true } : { ok: false, error: updated.error };
  }, [settingsDirectory]);

  /**
   * Writes a local server's collected environment values as workspace
   * credentials and returns their references, keyed by env name. The saved
   * config gets only those references, never the secrets.
   *
   * The credential route addresses a configured server, so the caller saves
   * the server first. A credential write does not advance the persisted
   * revision.
   */
  const writeMcpEnvCredentials = React.useCallback(async (
    entry: CatalogEntry,
    values: Array<{ envName: string; value: string }>,
  ): Promise<{ ok: true; refs: Record<string, string> } | { ok: false; error: string }> => {
    const workspace = await canonicalClient.resolveWorkspace(resolveMcpDirectory(settingsDirectory));
    const { persistedRevision } = await canonicalClient.getWorkspaceMcpConfig(workspace.workspaceId);
    const refs: Record<string, string> = {};
    for (const row of values) {
      const credential = await canonicalClient.writeWorkspaceMcpCredential(workspace.workspaceId, entry.id, {
        persistedRevision,
        value: row.value,
      });
      refs[row.envName] = credential.credentialRef;
    }
    return { ok: true, refs };
  }, [settingsDirectory]);

  /**
   * One Install pass over every component of the entry: the MCP server and
   * the skills. Already-installed components are skipped, so a re-run cannot
   * fail on "already exists". Skills install through the Skills catalog page,
   * which owns the repository scan and the conflict prompt.
   */
  const installEntry = React.useCallback(async (entry: CatalogEntry, only?: CatalogComponent, targetScope?: 'project' | 'user') => {
    setBusyId(entry.id);
    try {
      let failed = false;
      let errorDetail: string | null = null;
      let hadAuthPending = false;
      let allAlreadyInstalled = true;
      let openedSettings = false;
      for (const component of only ? [only] : entry.components) {
        if (component.kind === 'mcp') {
          if (isMcpInstalled(entry)) continue;
          allAlreadyInstalled = false;
          const values: Record<string, string> = {};
          for (const input of entry.inputs ?? []) values[input.id] = readInput(entry, input.id);
          const scope = targetScope ?? (hasSelectedProject ? 'project' : 'user');
          const config = buildCatalogMcpConfig(entry, component, values, scope);
          // An existing server is retried by configuring it again; create is only for a new id.
          const existingServer = mcpServers.find((server) => server.serverId === entry.id);
          const existingEnvRefs = existingServer?.transport.type === 'stdio'
            ? existingServer.transport.envCredentialRefs ?? {}
            : {};
          const filledEnv = component.local && (component.local.envInputs?.length ?? 0) > 0
            ? readFilledEnvValues(entry, component)
            : [];
          // The credential route addresses a configured server, and an env
          // reference is what lets a local server connect. So the server is
          // saved first (enabled, as usual), then each value is written as a
          // workspace credential, then one save adds the references. A first
          // save that persisted but could not connect is expected here and is
          // not the install's outcome; the save after the references is.
          let attempted: { result: McpMutationResult } | { failure: unknown };
          if (filledEnv.length > 0) {
            const firstConfig: MCPServerConfig = config.transport.type === 'stdio' && Object.keys(existingEnvRefs).length > 0
              ? { ...config, transport: { ...config.transport, envCredentialRefs: existingEnvRefs } }
              : config;
            const firstSave = await (existingServer ? updateMcp(entry.id, firstConfig, settingsDirectory) : createMcp(firstConfig, settingsDirectory))
              .then((result) => ({ result }))
              .catch((failure) => ({ failure }));
            if ('failure' in firstSave) {
              failed = true;
              errorDetail = firstSave.failure instanceof Error ? firstSave.failure.message : String(firstSave.failure);
              continue;
            }
            // No `result` means the save itself was refused (authorization,
            // validation, conflict), so nothing was persisted to reference.
            if (!firstSave.result.ok && firstSave.result.result === undefined) {
              failed = true;
              errorDetail = firstSave.result.error;
              continue;
            }
            let written: { ok: true; refs: Record<string, string> } | { ok: false; error: string };
            try {
              written = await writeMcpEnvCredentials(entry, filledEnv);
            } catch (failure) {
              failed = true;
              errorDetail = failure instanceof Error ? failure.message : String(failure);
              continue;
            }
            if (!written.ok) {
              // The server stays saved without its environment, as a token
              // install stays saved when its credential write fails.
              failed = true;
              errorDetail = written.error;
              continue;
            }
            const refs = { ...existingEnvRefs, ...written.refs };
            const finalConfig: MCPServerConfig = config.transport.type === 'stdio'
              ? { ...config, transport: { ...config.transport, envCredentialRefs: refs } }
              : config;
            attempted = await updateMcp(entry.id, finalConfig, settingsDirectory)
              .then((result) => ({ result }))
              .catch((failure) => ({ failure }));
          } else {
            attempted = await (existingServer ? updateMcp(entry.id, config, settingsDirectory) : createMcp(config, settingsDirectory))
              .then((result) => ({ result }))
              .catch((failure) => ({ failure }));
          }
          if ('failure' in attempted) {
            failed = true;
            errorDetail = attempted.failure instanceof Error ? attempted.failure.message : String(attempted.failure);
            continue;
          }
          // A server saved with authorization pending is a sign-in, not a
          // failed install: the reason the save could not connect is what the
          // panel is about to finish.
          if (attempted.result.outcome === 'saved-needs-auth') {
            hadAuthPending = true;
            showEntry(entry.id, true);
          } else if (!attempted.result.ok) {
            failed = true;
            errorDetail = attempted.result.error;
            continue;
          } else if (component.auth === 'oauth') {
            showEntry(entry.id);
          }
          if (component.auth === 'token') {
            try {
              const attached = await attachMcpToken(entry, component, readToken(entry));
              if (!attached.ok) {
                failed = true;
                errorDetail = attached.error;
                continue;
              }
            } catch (failure) {
              failed = true;
              errorDetail = failure instanceof Error ? failure.message : String(failure);
              continue;
            }
          }
          try {
            // The authoritative probe records this server's own state (connected, sign-in required or failed).
            await useMcpStore.getState().testConnection(entry.id, settingsDirectory);
          } catch (error) {
            if (component.auth !== 'oauth') toast.error(problemMessage(error, t('integrationsCatalog.connect.failed', { name: entry.name })));
          }
          await useMcpStore.getState().refresh({ directory: settingsDirectory, silent: true });
          if (component.auth === 'oauth') showEntry(entry.id);
        } else {
          if (isSkillInstalled(component)) continue;
          allAlreadyInstalled = false;
          openedSettings = true;
        }
      }
      if (openedSettings) {
        setSettingsPage('skills.catalog');
        setSettingsDialogOpen(true);
      }
      if (allAlreadyInstalled) {
        return;
      }
      if (failed) {
        toast.error(t('integrationsCatalog.install.failed', { name: entry.name }), {
          description: errorDetail ?? undefined,
        });
      } else if (hadAuthPending) {
        toast.info(t('integrationsCatalog.install.savedNeedsAuth', { name: entry.name }));
      } else if (!openedSettings) {
        toast.success(t('integrationsCatalog.install.success', { name: entry.name }));
      }
    } finally {
      setBusyId(null);
    }
  }, [attachMcpToken, createMcp, hasSelectedProject, isMcpInstalled, isSkillInstalled, mcpServers, readFilledEnvValues, readInput, readToken, setSettingsDialogOpen, setSettingsPage, settingsDirectory, showEntry, t, updateMcp, writeMcpEnvCredentials]);
  /** One Uninstall pass: removes the MCP server and the installed skills. */
  const uninstallEntry = React.useCallback(async (entry: CatalogEntry) => {
    setBusyId(entry.id);
    setConfirm(null);
    try {
      let failed = false;
      let errorDetail: string | null = null;
      const mcp = catalogMcpComponent(entry);
      if (mcp && isMcpInstalled(entry)) {
        const result = await deleteMcp(entry.id, settingsDirectory);
        if (!result.ok) {
          failed = true;
          errorDetail = t('integrationsCatalog.uninstall.mcpDetail', { name: entry.id });
        }
        void refreshMcpStatus({ directory: settingsDirectory, silent: true });
      }
      for (const component of entry.components) {
        // Deletion keys on the authored folder while the installed check also
        // matches the SKILL.md frontmatter name; the two differ for some
        // vendors (Vercel's react skill). Only the catalog's own copy goes.
        if (component.kind === 'skill') {
          const reported = skillReportedName(component);
          const skill = skills.find((candidate) =>
            candidate.authoredSkillId === component.skillDir && candidate.name === reported);
          const authoredSkillId = skill?.authoredSkillId;
          const scope = skill?.scope;
          if (skill && authoredSkillId && (scope === 'workspace' || scope === 'agent')) {
            const ok = await useSkillsStore.getState().deleteSkill({ scope, authoredSkillId }, currentDirectory);
            if (!ok) {
              failed = true;
              errorDetail = t('integrationsCatalog.uninstall.skillDetail', { name: component.skillDir });
            }
          }
        }
      }
      if (failed) {
        toast.error(t('integrationsCatalog.uninstall.failed', { name: entry.name }), {
          description: errorDetail ?? undefined,
        });
      } else {
        toast.success(t('integrationsCatalog.uninstall.success', { name: entry.name }));
      }
    } finally {
      setBusyId(null);
    }
  }, [currentDirectory, deleteMcp, isMcpInstalled, refreshMcpStatus, settingsDirectory, skills, t]);

  /** Install, or the detail page when the entry still needs a token or a field filled in there. */
  const promptInstall = (entry: CatalogEntry, component?: CatalogComponent) => {
    const hasMcp = entry.components.some((c) => c.kind === 'mcp');
    if (hasMcp && !isMcpInstalled(entry)) {
      setSelectedScope(hasSelectedProject ? 'project' : 'user');
      setScopeDialogState({ entry, component });
      return;
    }
    void installEntry(entry, component);
  };

  const requestInstall = (entry: CatalogEntry) => {
    if (!canInstallEntry(entry)) {
      showEntry(entry.id);
      return;
    }
    promptInstall(entry);
  };

  return {
    fields, busyId, requestInstall, promptInstall, installEntry, uninstallEntry,
    confirm, setConfirm, scopeDialogState, setScopeDialogState, selectedScope, setSelectedScope,
  };
}

export type CatalogInstallation = ReturnType<typeof useCatalogInstallation>;
