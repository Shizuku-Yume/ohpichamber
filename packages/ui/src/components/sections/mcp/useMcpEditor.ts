import React from 'react';
import { MCPServerConfigSchema, type MCPServerConfig } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import {
  useAutosave,
  AUTOSAVE_SAVED,
  AUTOSAVE_UNCHANGED,
  autosaveFailed,
} from '@/components/sections/shared/SettingsAutosave';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useI18n } from '@/lib/i18n';
import { useMcpConfigStore, resolveMcpDirectory } from '@/stores/useMcpConfigStore';
import { isMcpServerConnected, useMcpStore } from '@/stores/useMcpStore';
import { problemMessage } from '@/lib/problemMessage';
import type { CredentialDraftRow } from './McpCredentialEditor';
import { normalizeEnvKey, parseImportedMcpSnippet } from './mcpImport';

export const REMOTE_TRANSPORT_LABELS = {
  http: 'HTTP',
  sse: 'SSE',
} as const satisfies Record<'http' | 'sse', string>;

export function useMcpEditor(initial: MCPServerConfig, directory: string | null, isNew: boolean) {
  const { t } = useI18n();
  const isReadOnly = initial.managed === false;
  const [draft, setDraft] = React.useState(initial);
  const [created, setCreated] = React.useState(!isNew);
  const createdRef = React.useRef(!isNew);
  const persistedServerId = React.useRef(initial.serverId);
  const saveTail = React.useRef(Promise.resolve());
  const baseline = React.useRef(isNew ? '' : JSON.stringify(initial));
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [probe, setProbe] = React.useState<string | null>(null);
  const [credentialRows, setCredentialRows] = React.useState<CredentialDraftRow[]>([]);
  const [bearerDraft, setBearerDraft] = React.useState('');
  const [savingCredentials, setSavingCredentials] = React.useState(false);
  const directoryKey = directory ? resolveMcpDirectory(directory) : '';
  const storeError = useMcpConfigStore(state => state.errorsByDirectory[directoryKey]);
  const applyResult = useMcpConfigStore(state => state.applyResultsByDirectory[directoryKey]);
  const statusError = useMcpStore(state => state.getErrorForDirectory(directory));
  const statusEntry = useMcpStore(state => state.getStatusForDirectory(directory)[initial.serverId]);
  const connected = created && isMcpServerConnected(statusEntry);

  const save = async () => {
    const captured = draft;
    const write = saveTail.current.then(async () => {
      if (!mounted.current || isReadOnly) return AUTOSAVE_UNCHANGED;
      // A new server is an in-memory draft until Create writes it once.
      if (!createdRef.current) return AUTOSAVE_UNCHANGED;
      const serialized = JSON.stringify(captured);
      if (serialized === baseline.current) return AUTOSAVE_UNCHANGED;
      const parsed = MCPServerConfigSchema.safeParse(captured);
      if (!parsed.success) return autosaveFailed(parsed.error.message);
      const runtimeKey = getRuntimeKey();
      if (getRuntimeKey() !== runtimeKey) return AUTOSAVE_UNCHANGED;
      const result = await useMcpConfigStore.getState().updateMcp(persistedServerId.current, parsed.data, directory);
      if (!mounted.current || getRuntimeKey() !== runtimeKey) return AUTOSAVE_UNCHANGED;
      if (result.result) baseline.current = serialized;
      if (!result.ok) return autosaveFailed(result.error);
      return AUTOSAVE_SAVED;
    });
    saveTail.current = write.then(() => undefined, () => undefined);
    return write;
  };
  const autosave = useAutosave(save);
  const requestSave = () => {
    if (isReadOnly) return;
    autosave.requestSave();
  };

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const updateTransport = (transport: MCPServerConfig['transport']) => {
    if (isReadOnly) return;
    setDraft(value => ({ ...value, transport }));
    requestSave();
  };

  const handleCreate = async () => {
    if (createdRef.current) return;
    const parsed = MCPServerConfigSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.message);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await useMcpConfigStore.getState().createMcp(parsed.data, directory);
      if (!mounted.current) return;
      if (result.result) {
        createdRef.current = true;
        persistedServerId.current = parsed.data.serverId;
        baseline.current = JSON.stringify(parsed.data);
        setCreated(true);
        void useMcpStore.getState().refresh({ directory, silent: true });
      }
      if (!result.ok) setError(problemMessage(result.error, t('settings.mcp.page.toast.saveFailed')));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const handleCancel = () => {
    useMcpConfigStore.getState().setMcpDraft(null);
    useMcpConfigStore.getState().setSelectedMcp(null);
  };

  const handleDelete = async () => {
    if (!createdRef.current) {
      handleCancel();
      return;
    }
    setDeleting(true);
    try {
      const result = await useMcpConfigStore.getState().deleteMcp(initial.serverId, directory);
      if (result.result) {
        setDeleteOpen(false);
        handleCancel();
        void useMcpStore.getState().refresh({ directory, silent: true });
      }
      if (!result.ok) setError(result.error);
    } finally {
      if (mounted.current) setDeleting(false);
    }
  };

  const handleConnectionAction = async () => {
    setBusy(true);
    setError(null);
    try {
      const nextEnabled = connected ? false : true;
      const result = await useMcpConfigStore.getState().updateMcp(initial.serverId, { enabled: nextEnabled }, directory);
      if (result.result) {
        if (JSON.stringify(draft) === baseline.current) baseline.current = JSON.stringify({ ...draft, enabled: nextEnabled });
        setDraft(value => ({ ...value, enabled: nextEnabled }));
        await useMcpStore.getState().refresh({ directory, silent: true });
      }
      if (!result.ok) throw new Error(problemMessage(result.error, t('settings.mcp.page.toast.saveFailed')));
      if (nextEnabled) await useMcpStore.getState().reconnect(initial.serverId, directory);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const handleTestConnection = async () => {
    setProbe(null);
    await run(async () => {
      const saved = await save();
      if (!saved.ok) throw new Error(saved.reason);
      const result = await useMcpStore.getState().testConnection(initial.serverId, directory);
      if (!mounted.current) return;
      setProbe(result.status === 'connected'
        ? t('settings.mcp.page.toast.connectionTestSucceeded')
        : result.error.detail || t('settings.mcp.page.toast.connectionTestFailed'));
    });
  };

  const saveCredentials = async () => {
    if (!createdRef.current) {
      setError(t('settings.mcp.page.toast.createServerBeforeLiveActions'));
      return;
    }
    const rows = credentialRows.filter((row) => row.key.trim() !== '' && row.value !== '');
    if (rows.length === 0 && !bearerDraft) return;
    setSavingCredentials(true);
    setError(null);
    const capturedDraft = draft;
    const runtimeKey = getRuntimeKey();
    const assertRuntime = () => {
      if (getRuntimeKey() !== runtimeKey) throw new Error('Runtime changed.');
    };
    try {
      assertRuntime();
      const saved = await save();
      assertRuntime();
      if (!saved.ok) throw new Error(saved.reason);
      assertRuntime();
      const workspace = await canonicalClient.resolveWorkspace(resolveMcpDirectory(directory));
      assertRuntime();
      let configuration = useMcpConfigStore.getState().configurationsByDirectory[directoryKey];
      if (!configuration) throw new Error(t('settings.mcp.page.toast.createServerBeforeLiveActions'));
      let persistedRevision = configuration.persistedRevision;
      const refs = new Map<string, string>(Object.entries(draft.transport.type === 'stdio'
        ? draft.transport.envCredentialRefs ?? {}
        : draft.transport.headerCredentialRefs ?? {}));
      for (const row of rows) {
        const key = draft.transport.type === 'stdio' ? normalizeEnvKey(row.key) : row.key;
        if (!key) continue;
        assertRuntime();
        const credential = await canonicalClient.writeWorkspaceMcpCredential(workspace.workspaceId, persistedServerId.current, { persistedRevision, value: row.value });
        assertRuntime();
        persistedRevision = credential.persistedRevision;
        refs.set(key, credential.credentialRef);
      }
      let bearerReference: string | undefined;
      if (bearerDraft) {
        assertRuntime();
        const credential = await canonicalClient.writeWorkspaceMcpCredential(workspace.workspaceId, persistedServerId.current, { persistedRevision, value: bearerDraft });
        assertRuntime();
        persistedRevision = credential.persistedRevision;
        bearerReference = credential.credentialRef;
      }
      // A credential write may advance the persisted revision; read it before CAS.
      if (configuration.persistedRevision !== persistedRevision) {
        assertRuntime();
        await useMcpConfigStore.getState().loadMcpConfigs({ directory, force: true });
        assertRuntime();
        configuration = useMcpConfigStore.getState().configurationsByDirectory[directoryKey];
        if (!configuration) throw new Error(t('settings.mcp.page.toast.createServerBeforeLiveActions'));
      }
      const nextRefs = Object.fromEntries(refs);
      let transport: MCPServerConfig['transport'];
      if (draft.transport.type === 'stdio') {
        transport = { ...draft.transport, envCredentialRefs: nextRefs };
      } else if (bearerReference) {
        transport = { ...draft.transport, credentialRef: bearerReference, headerCredentialRefs: nextRefs };
      } else {
        transport = { ...draft.transport, headerCredentialRefs: nextRefs };
      }
      assertRuntime();
      const updated = await useMcpConfigStore.getState().updateMcp(persistedServerId.current, { transport }, directory);
      assertRuntime();
      if (!updated.result) {
        throw new Error(!updated.ok ? problemMessage(updated.error, t('settings.mcp.page.toast.saveFailed')) : t('settings.mcp.page.toast.saveFailed'));
      }
      if (!mounted.current) return;
      assertRuntime();
      setDraft(value => {
        if (value.transport.type !== transport.type) return value;
        let next = value;
        if (value.transport.type === 'stdio') {
          next = { ...value, transport: { ...value.transport, envCredentialRefs: nextRefs } };
        } else if (bearerReference) {
          next = { ...value, transport: { ...value.transport, credentialRef: bearerReference, headerCredentialRefs: nextRefs } };
        } else {
          next = { ...value, transport: { ...value.transport, headerCredentialRefs: nextRefs } };
        }
        if (JSON.stringify(value) === JSON.stringify(capturedDraft)) baseline.current = JSON.stringify(next);
        return next;
      });
      setCredentialRows([]);
      setBearerDraft('');
      if (!updated.ok) setError(updated.error);
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (mounted.current) setSavingCredentials(false);
    }
  };

  const removeCredentialReference = (key: string) => {
    if (draft.transport.type === 'stdio') {
      const envCredentialRefs = { ...draft.transport.envCredentialRefs };
      delete envCredentialRefs[key];
      updateTransport({ ...draft.transport, envCredentialRefs });
      return;
    }
    const headerCredentialRefs = { ...draft.transport.headerCredentialRefs };
    delete headerCredentialRefs[key];
    updateTransport({ ...draft.transport, headerCredentialRefs });
  };

  const removeBearerReference = () => {
    if (draft.transport.type === 'stdio') return;
    const next = { ...draft.transport };
    delete next.credentialRef;
    updateTransport(next);
  };

  const importSnippet = (snippet: string) => {
    const imported = parseImportedMcpSnippet(snippet);
    setDraft({ ...imported.server, serverId: initial.serverId, scope: draft.scope ?? initial.scope ?? 'project' });
    setCredentialRows(imported.credentials);
    setBearerDraft('');
    return imported;
  };

  const retryApply = () => run(async () => {
    const result = await useMcpConfigStore.getState().apply(directory);
    if (!result.ok) throw new Error(result.error);
  });

  return {
    draft, setDraft, isReadOnly, created, busy, error: error || storeError || statusError,
    autosave, requestSave, updateTransport, handleCreate, handleCancel,
    deleteOpen, setDeleteOpen, deleting, handleDelete,
    probe, statusEntry, connected, handleConnectionAction, handleTestConnection, applyResult, retryApply,
    importSnippet,
    credentialEditor: {
      rows: credentialRows,
      bearerDraft: draft.transport.type === 'stdio' ? '' : bearerDraft,
      onRowsChange: setCredentialRows,
      onBearerDraftChange: setBearerDraft,
      onRemoveReference: removeCredentialReference,
      onRemoveBearer: removeBearerReference,
      onSave: () => void saveCredentials(),
      saving: savingCredentials,
      disabled: !created || savingCredentials,
    },
  };
}
