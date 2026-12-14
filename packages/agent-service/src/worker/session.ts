import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAgentSession, type ExtensionFactory } from '@oh-my-pi/pi-coding-agent/sdk';
import { EventBus } from '@oh-my-pi/pi-coding-agent/utils/event-bus';
import type { SubagentLifecyclePayload } from '@oh-my-pi/pi-coding-agent/task';
import type { CompletedRewindState } from '@oh-my-pi/pi-coding-agent/tools/checkpoint';
import { AgentLifecycleManager } from '@oh-my-pi/pi-coding-agent/registry/agent-lifecycle';
import { USER_INTERRUPT_LABEL } from '@oh-my-pi/pi-coding-agent/session/messages';
import type { AgentSession } from '@oh-my-pi/pi-coding-agent/session/agent-session';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { Settings } from '@oh-my-pi/pi-coding-agent/config/settings';
import { AgentRegistry } from '@oh-my-pi/pi-coding-agent/registry/agent-registry';
import { JobWidgets } from '@oh-my-pi/pi-coding-agent/job-widgets/registry';
import { createModelJobCaptionWriter } from '@oh-my-pi/pi-coding-agent/job-widgets/caption';
import { listServicesTolerant, sendService, serviceLogs, stopService } from '@oh-my-pi/pi-coding-agent/launch/services';
import { cfgAsyncWidgets, cfgToolsApprovalMode, cfgToolsIntentTracing } from '@oh-my-pi/pi-coding-agent/tools/settings';
import type { ToolSession } from '@oh-my-pi/pi-coding-agent/tools';
import { resolveToolTier } from '@oh-my-pi/pi-coding-agent/tools/approval';
import { initializeExtensions } from '@oh-my-pi/pi-coding-agent/modes/runtime-init';
import type { RpcBtwController } from '@oh-my-pi/pi-coding-agent/modes/rpc/rpc-btw';
import type { RunOrigin } from '@ohpichamber/agent-contract';
import { cfgTaskAgentIdleTtlMs, cfgTaskCrossInstance } from '@oh-my-pi/pi-coding-agent/task/settings';
import { createPersistedSubagentReviverFactory } from '@oh-my-pi/pi-coding-agent/task/persisted-revive';
import type { WorkerBootstrapMessage, WorkerInteraction, WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import type { ProjectionInput, ProjectionSeed } from '../projection/protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import { WorkerInteraction as NativeInteraction } from './interaction.ts';
import { nativePrivateRootContext, rememberPrivateRoots, type WorkerProjection } from './projection.ts';
import { WorkerCatalogs } from './catalogs.ts';
import { WorkerMcp } from './mcp.ts';
import { NativeMcpCredentials } from './mcp-credentials.ts';
import { WorkerShell } from './shell.ts';
import { WorkerCompletion } from './completion.ts';
import { consumePrewarmedNativeRuntime, nativeExtensionRoots, nativeModelsContext, nativeSkillOptions, openNativeRuntime } from './native-runtime.ts';
import { createHostToolController, normalizeHostToolEnablement, type HostToolName } from './host-tool.ts';
import { goalGuidanceExtension } from './goal-guidance.ts';
import { wakeReplyGuidanceExtension } from './wake-reply-guidance.ts';
import type { WorkerHostInvoke } from './host-actions.ts';
import { cfgTitleRefreshOnReplan } from '@oh-my-pi/pi-coding-agent/utils/title-settings';
import { createSessionApproval } from './session-approval-lifecycle.ts';
import { pinForkApprovalModeDefault } from '@oh-my-pi/pi-coding-agent/ohpichamber/session-settings';
import { nativePluginExtensionPaths } from './native-plugin-loader.ts';
import { NativeCacheWarming } from './catalog-warming.ts';
import type { SuggestionDriver } from './suggestion.ts';
import { SessionRuntime, type NativeAdmission } from './session-runtime.ts';
import { handleSessionEvent } from './session-events.ts';
import { runPromptOperation, selectOptions } from './session-prompts.ts';
import { runPlanOperation } from './session-plan.ts';
import { selectBranch, runBranchOperation } from './session-branch.ts';
import { runSubagentOperation } from './session-subagents.ts';
import { executeSessionCommand } from './session-commands.ts';
import { applyWebSearchChanges } from './session-web-search.ts';

export class WorkerSession {
  readonly session: AgentSession;
  readonly btw: RpcBtwController;
  readonly suggestionDriver: SuggestionDriver;
  private readonly unsubscribe: () => void;
  private readonly operations = new Set<Promise<WorkerOperationResult>>();
  /** Non-blocking initial MCP application; awaited only during close. */
  mcpStartup: Promise<void> | undefined;

  private constructor(private readonly runtime: SessionRuntime) {
    this.session = runtime.session;
    this.btw = runtime.btw;
    this.suggestionDriver = runtime.suggestionDriver;
    this.unsubscribe = this.session.subscribe(event => this.handleSessionEvent(event));
  }

  get sessionId(): string { return this.runtime.sessionId; }
  get sessionFile(): string { return this.runtime.sessionFile; }
  get completedRewindState(): CompletedRewindState | undefined {
    return this.session.getLastCompletedRewind();
  }

  static async open(input: WorkerBootstrapMessage, publish: (inputs: ProjectionInput[]) => void, onInteraction: (interaction: WorkerInteraction) => void, onFatal: () => void, invokeHostAction: WorkerHostInvoke, onSubagent: (payload: SubagentLifecyclePayload & { assignment?: string; task?: string }) => void): Promise<WorkerSession> {
    if (input.mcpConfiguration && !input.mcpConfigPath) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'MCP storage ownership is missing');
    if (input.skillSources && !input.agentDirectoryId) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Skill source ownership is missing');
    const prewarmed = await consumePrewarmedNativeRuntime(input);
    const runtime = prewarmed?.runtime ?? await openNativeRuntime(input);
    const { authStorage, settings, modelRegistry } = runtime;
    let manager: SessionManager | undefined;
    let session: AgentSession | undefined;
    let shell: WorkerShell | undefined;
    let projection: WorkerProjection | undefined;
    let owned: WorkerSession | undefined;
    const admission: NativeAdmission = { skillsAvailable: !input.skillSources };
    // One mutable identity object is shared by the catalogs, the MCP manager
    // and the host-tool scope, so a completed `/btw` branch rekeys them all at
    // once instead of leaving a retired root id on any published catalog.
    const worker = { workspaceId: input.workspaceId, rootSessionId: input.rootSessionId, workerGeneration: input.workerGeneration };
    const interaction = new NativeInteraction({
      request: onInteraction,
      currentTurn: () => projection?.currentTurn()?.turnId,
      // `toolCallToSubagentId` is filled by subagent event frames after the
      // session owns the maps; the lookup defers to them at request time.
      subagentForToolCall: toolCallId => {
        const session = owned?.runtime;
        if (!session) return undefined;
        const subagentId = session.toolCallToSubagentId.get(toolCallId);
        if (!subagentId) return undefined;
        const childSessionId = session.liveSubagents.get(subagentId)?.childSessionId;
        return { subagentId, ...(childSessionId === undefined ? {} : { childSessionId }) };
      },
    });
    const observer: ExtensionFactory = api => {
      api.on('tool_call', async (event, ctx) => {
        interaction.observeToolCall(event);
        if ((!ctx?.agent || ctx.agent.kind === 'main') && admission.profile && admission.profile.allowedTools !== null && !admission.profile.allowedTools.includes(event.toolName)) return { block: true, reason: 'Selected agent profile does not permit this tool' };
      });
      api.on('before_agent_start', () => undefined);
      api.on('tool_approval_requested', (event, ctx) => { interaction.observeApproval(event, ctx); });
      api.on('tool_result', event => { interaction.forgetToolCall(event.toolCallId); });
      api.on('tool_approval_resolved', event => { interaction.forgetToolCall(event.toolCallId); });
    };
    const mcpCredentials = new NativeMcpCredentials(authStorage, input.workspaceId, join(input.agentDirectory, 'mcp.json'));
    const mcp = input.mcpConfigPath ? new WorkerMcp({
      cwd: input.cwd, configPath: input.mcpConfigPath,
      userConfigPath: join(input.agentDirectory, 'mcp.json'),
      worker, authStorage,
      resolveCredentialRef: (reference, scope) => mcpCredentials.resolve(reference, { scope }),
      resolveCommand: async transport => transport.command,
      sanitizeTool: tool => ({ ...tool, description: tool.description.split(input.cwd).join('[workspace]').split(input.agentDirectory).join('[agent-directory]') }),
      onCatalog: state => publish([{ timestamp: Date.now(), event: { type: 'catalog.updated', catalog: { kind: 'mcp', state } } }]),
      onRuntimeFailure: error => { process.stderr.write(`${JSON.stringify({ type: 'mcp.runtime.failure', error })}\n`); },
      isCurrent: () => !owned || !owned.runtime.closed && !owned.runtime.failed,
    }) : undefined;
    try {
      const pluginExtensionPaths = await (prewarmed?.pluginExtensionPaths ?? nativePluginExtensionPaths(input.cwd));
      pinForkApprovalModeDefault(settings, cfgToolsApprovalMode);
      const directory = input.sessionsDirectory ?? SessionManager.getDefaultSessionDir(input.cwd, input.agentDirectory);
      manager = input.sessionFile
        ? await SessionManager.open(input.sessionFile, directory, undefined, { initialCwd: input.cwd, throwIfMissing: true })
        : SessionManager.create(input.cwd, directory);
      const nativeManager = manager;
      const { bridge: permissionBridge, bashPolicy } = createSessionApproval(
        settings,
        input.cwd,
        { getSessionFile: () => nativeManager.getSessionFile() ?? null, getCwd: () => nativeManager.getCwd() },
        (toolCall, options, sessionRuleKey, signal, steeringSignal) => interaction.requestPermission(toolCall, options, sessionRuleKey, signal, steeringSignal),
      );
      const subagentEventBus = new EventBus();
      // OMP owns titles. The worker runs its own automatic title after an idle
      // turn so the title provider can be pinned and authorized before its
      // credentials are released; OMP's autoTitle and replan title paths have
      // no such seam.
      cfgTitleRefreshOnReplan.override(settings, false);
      cfgTaskCrossInstance.override(settings, false);
      if (!cfgToolsIntentTracing.isConfigured(settings)) cfgToolsIntentTracing.override(settings, true);
      const initialHostTools = normalizeHostToolEnablement(input.hostTools);
      const hostToolsController = createHostToolController({
        scope: { sessionId: input.rootSessionId, rootSessionId: input.rootSessionId, workspaceId: input.workspaceId },
        invoke: invocation => invokeHostAction(invocation.request, invocation.signal),
        approveSecretRun: async (toolCallId, command, signal) => {
          const decision = bashPolicy.approval(command);
          if (decision !== 'read' && decision !== 'write' && decision !== 'exec' && decision.policy === 'deny') {
            throw new ProjectionError(403, 'UNAUTHORIZED', 'Native command policy refused the secret command');
          }
          if (!await interaction.approveSecretCommand(toolCallId, command, signal)) {
            throw new ProjectionError(403, 'UNAUTHORIZED', 'Secret command approval was rejected');
          }
        },
        initialEnablement: initialHostTools,
      });
      const result = await createAgentSession({
        cwd: input.cwd, agentDir: input.agentDirectory, sessionManager: manager, authStorage, modelRegistry, settings,
        initialModelRefreshStrategy: 'offline',
        autoTitle: false,
        cacheWarming: 'idle',
        enableMCP: mcp !== undefined, mcpManager: mcp, disableExtensionDiscovery: true,
        tuiTranscript: true,
        hasUI: true, interactivePrompts: true, subagentEventBus, extensions: [observer, hostToolsController.extension, goalGuidanceExtension, wakeReplyGuidanceExtension],
        extensionRoots: () => nativeExtensionRoots(settings, pluginExtensionPaths),
      });
      session = result.session;
      if (result.extensionsResult.errors.length > 0) {
        throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native plugin or local extension failed to load');
      }
      const nativeSession = session;
      nativeSession.setClientBridge(permissionBridge.clientBridge);
      hostToolsController.bindSession(nativeSession);
      mcp?.attachSession(nativeSession);
      result.setToolUIContext(interaction.ui, true);
      Settings.watchWith(settings);
      settings.startWatching();
      const warming = new NativeCacheWarming({ cwd: input.cwd, agentDirectory: input.agentDirectory, session: nativeSession });
      const catalogs = new WorkerCatalogs({
        ...nativeModelsContext(runtime, () => nativeSession.sessionManager.getSessionId()), worker,
        warming,
        session: nativeSession,
        cwd: input.cwd, agentDirectory: input.agentDirectory, agentDirectoryId: input.agentDirectoryId ?? input.workerGeneration,
        get extensionRoots() { return nativeExtensionRoots(settings, pluginExtensionPaths); },
        get options() { return nativeSkillOptions(settings, pluginExtensionPaths); },
        availableToolNames: () => nativeSession.getAllToolInfos().map(tool => tool.name),
        publishSkills: async staged => {
          type SkillPayload = (typeof staged)[number] & { content?: string };
          const capture = (skills: readonly SkillPayload[]) => skills.map(skill => JSON.stringify({ name: skill.name, description: skill.description, filePath: skill.filePath, baseDir: skill.baseDir, source: skill.source, hide: skill.hide, containRoot: skill.containRoot, content: skill.content, metadata: skill._source })).sort();
          const expected = capture(staged);
          const current = capture(nativeSession.skills);
          const match = expected.length === current.length && expected.every((desc, i) => desc === current[i]);
          if (!match) {
            await nativeSession.refreshSkills();
            const actual = capture(nativeSession.skills);
            if (expected.length !== actual.length || expected.some((skill, index) => skill !== actual[index])) throw new ProjectionError(503, 'SKILL_APPLY_FAILED', 'Native skill publication changed during application');
          }
        },
        setSkillsRuntimeAvailable: available => { admission.skillsAvailable = available; },
      });
      const nativeOwnerId = nativeSession.getAgentId();
      if (!nativeSession.asyncJobManager || nativeOwnerId === undefined) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Native shell ownership is unavailable');
      const captioner = createModelJobCaptionWriter({
        sessionId: () => input.rootSessionId,
        settings: nativeSession.settings,
        modelRegistry: nativeSession.modelRegistry,
      });
      const widgets = new JobWidgets({
        captioner,
        enabled: () => cfgAsyncWidgets.get(nativeSession.settings),
      });
      const toolSession: ToolSession = Object.assign(Object.create(nativeSession), {
        cwd: input.cwd,
        hasUI: true,
        getSessionId: () => input.rootSessionId,
        getAgentId: () => nativeOwnerId,
        getSessionFile: () => manager?.getSessionFile() ?? undefined,
        getSessionSpawns: () => { const file = manager?.getSessionFile(); return file ? file.replace(/\.jsonl$/, '') : null; },
        registerSessionChangeCallback: nativeSession.registerSessionChangeCallback.bind(nativeSession),
        queueLaunchCompletion: nativeSession.queueLaunchCompletion.bind(nativeSession),
      });
      // Subscribe before readiness and prompt admission; factory creation starts no Bash jobs.
      shell = new WorkerShell({
        manager: nativeSession.asyncJobManager, nativeOwner: { agentId: nativeOwnerId, registry: AgentRegistry.global() },
        workspaceId: input.workspaceId, projectId: input.projectId, sessionId: input.rootSessionId,
        retiredSessionIds: input.retiredSessionIds,
        workerGeneration: input.workerGeneration, epoch: input.observationEpoch ?? randomUUID(), cwd: input.cwd,
        widgets,
        listServices: async () => {
          const res = await listServicesTolerant(toolSession);
          if (res.error) {
            throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', `Daemon broker list failed: ${res.error}`);
          }
          return res.services;
        },
        serviceLogs: async (name: string) => {
          return serviceLogs(toolSession, name);
        },
        sendServiceInput: async (serviceName: string, inputData: string) => {
          await sendService(toolSession, serviceName, inputData);
        },
        stopService: async (name: string) => {
          await stopService(toolSession, name);
        },
        privateRoots: nativePrivateRootContext(manager),
      });
      const completion = new WorkerCompletion(modelRegistry, input.workspaceId, (selection, controls) => catalogs.resolveSelection(selection, controls));
      await manager.ensureOnDisk();
      const sessionFile = manager.getSessionFile();
      if (!sessionFile) throw new ProjectionError(503, 'SESSION_RESTORE_FAILED', 'Session storage is unavailable');
      await rememberPrivateRoots(manager, input);
      owned = new WorkerSession(new SessionRuntime(
        nativeSession, authStorage, sessionFile, publish, input.rootSessionId, input.cwd, onFatal,
        interaction, catalogs, mcp, shell, completion, admission, onSubagent, subagentEventBus,
        permissionBridge, worker, runtime.sanitizeProviderError, input.agentDirectory, hostToolsController,
      ));
      // Persisted subagents must be revivable after a worker restart: the factory
      // rebuilds one from its transcript, and the TTL mirrors the native task-agent
      // idle setting so a parked agent is collected exactly when OMP would.
      AgentLifecycleManager.global().setPersistedSubagentReviverFactory(
        createPersistedSubagentReviverFactory({
          session: nativeSession, authStorage, modelRegistry, settings: nativeSession.settings,
          enableLsp: true, eventBus: subagentEventBus, subagentEventBus,
        }),
        () => Math.trunc(Number(cfgTaskAgentIdleTtlMs.get(nativeSession.settings)) || 0),
      );
      await owned.runtime.modeController.goal.reconcile();
      await owned.runtime.modeController.restore();
      projection = owned.runtime.projection;
      // External MCP servers can take tens of seconds to handshake; the first
      // prompt must not wait for them. Start the connection in the background,
      // publish the ready catalog when it lands, and keep the worker open on
      // failure (a slow or broken external server never fails the session).
      if (input.mcpConfiguration && mcp) {
        const initialMcpConfiguration = input.mcpConfiguration;
        owned.mcpStartup = mcp.apply({ persistedRevision: initialMcpConfiguration.persistedRevision }, initialMcpConfiguration)
          .then(outcome => {
            if (outcome.outcome !== 'applied') {
              process.stderr.write(`${JSON.stringify({ type: 'mcp.runtime.failure', error: { code: 'MCP_APPLY_FAILED', detail: 'Initial MCP configuration was not applied; prompt admission stays available.' } })}\n`);
            }
          })
          .catch(() => {
            process.stderr.write(`${JSON.stringify({ type: 'mcp.runtime.failure', error: { code: 'MCP_APPLY_FAILED', detail: 'Initial MCP configuration could not be applied; prompt admission stays available.' } })}\n`);
          });
      }
      // Skill publications are generation-local; an untouched configuration still has CAS revision zero.
      const postInitTasks: Promise<unknown>[] = [];
      if (input.skillSources) postInitTasks.push(catalogs.skills.apply(input.skillSources, '1'));
      if (input.options) postInitTasks.push(selectOptions(owned.runtime, input.options, !input.sessionFile));
      postInitTasks.push(initializeExtensions(nativeSession, {
        mode: 'rpc', uiContext: interaction.ui,
        reportSendError: () => owned?.runtime.fail(), reportRuntimeError: () => owned?.runtime.fail(), onShutdown: onFatal,
      }));
      const sessionWarmingMode = input.sessionWarmingMode;
      const startupWarming = sessionWarmingMode !== undefined && sessionWarmingMode !== null
        ? Promise.resolve().then(() => warming.apply(sessionWarmingMode))
        : warming.read(input.workspaceId, '0').then(w => warming.apply(w.mode));
      postInitTasks.push(startupWarming.catch(() => { }));
      await Promise.all(postInitTasks);
      owned.runtime.syncTodoAutoClear();
      return owned;
    } catch (error) {
      interaction.close();
      settings.stopWatching();
      settings.releaseWatching();
      if (owned) await owned.close();
      else {
        try { await shell?.close(); }
        finally {
          try { await mcp?.close(); }
          finally { try { if (session) await session.dispose(); else await manager?.close(); } finally { authStorage.close(); } }
        }
      }
      throw error;
    }
  }

  handleSessionEvent(event: Parameters<Parameters<AgentSession['subscribe']>[0]>[0]): void {
    handleSessionEvent(this.runtime, event);
  }

  seed(): ProjectionSeed { return this.runtime.seed(); }
  get continuationPending(): boolean { return this.runtime.continuationPending; }
  mode() { return this.runtime.mode(); }

  /** Start a turn initiated by OMP, without creating or retaining a Host prompt. */
  startWorkerRun(origin: Exclude<RunOrigin, 'host'>, start: () => Promise<boolean>): Promise<boolean> {
    return this.runtime.startWorkerRun(origin, start);
  }

  async toggleHostTool(toolName: HostToolName, enabled: boolean): Promise<void> {
    await this.runtime.hostToolsController?.toggle(toolName, enabled);
  }

  async configureHostTools(tools: Partial<Record<HostToolName, boolean>>): Promise<void> {
    await this.runtime.hostToolsController?.configure(tools);
  }

  operation(operation: WorkerOperation): Promise<WorkerOperationResult> {
    const task = this.executeOperation(operation);
    this.operations.add(task);
    void task.then(() => this.operations.delete(task), () => this.operations.delete(task));
    return task;
  }

  private async mcpResult(request: Extract<WorkerOperation, { type: 'mcp' }>['operation']): Promise<WorkerOperationResult> {
    if (!this.runtime.mcp) throw new ProjectionError(503, 'MCP_APPLY_FAILED', 'MCP runtime ownership is unavailable');
    switch (request.type) {
      case 'read': return { type: 'mcp', result: { type: 'catalog', catalog: this.runtime.mcp.read(request.configuration) } };
      case 'persist': return { type: 'mcp', result: { type: 'persisted', configuration: await this.runtime.mcp.persist(request.request, request.configuration) } };
      case 'apply': return { type: 'mcp', result: { type: 'applied', result: await this.runtime.mcp.apply(request.request, request.configuration) } };
      case 'reconnect': return { type: 'mcp', result: { type: 'catalog', catalog: await this.runtime.mcp.reconnect(request.serverId, request.request, request.configuration) } };
      case 'oauth.status': return { type: 'mcp', result: { type: 'oauth', result: await this.runtime.mcp.oauthRead(request.serverId, request.configuration) } };
      case 'oauth': return { type: 'mcp', result: { type: 'oauth', result: await this.runtime.mcp.oauthExecute(request.serverId, request.request, request.configuration) } };
      case 'test': return { type: 'mcp', result: { type: 'tested', result: await this.runtime.mcp.test(request.serverId, request.configuration) } };
      case 'secret.write': throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'MCP credential writes belong to the workspace owner');
      case 'discover': throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'MCP tool discovery belongs to the workspace owner');
    }
  }

  private async executeOperation(operation: WorkerOperation): Promise<WorkerOperationResult> {
    const owner = this.runtime;
    if (owner.closed || owner.failed) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Worker session is unavailable');
    if (owner.controllingBranch) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Native branch selection is in progress');
    if ((owner.compacting || owner.session.isCompacting) && !['compact.abort', 'abort', 'history', 'question.resolve', 'approval.resolve'].includes(operation.type)) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Session compaction is in progress');
    if (owner.reviewingPlan && !['compact.abort', 'abort', 'question.resolve', 'history'].includes(operation.type)) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Plan review transition is in progress');
    switch (operation.type) {
      case 'goal':
      case 'mode.set':
      case 'compact.abort':
      case 'compact':
        return runPlanOperation(owner, operation);
      case 'session.rename': {
        await owner.binding;
        if (!await owner.session.sessionManager.setSessionName(operation.title, 'user')) throw new ProjectionError(400, 'INVALID_REQUEST', 'Session title is empty');
        await owner.session.sessionManager.flush();
        const title = owner.session.sessionManager.getSessionName();
        if (!title) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Session title was not persisted');
        return { type: 'session.rename', title };
      }
      case 'web-search': {
        if (operation.operation.type !== 'apply') throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'Search mutations require their workspace owner');
        const result = await applyWebSearchChanges(owner, operation.operation);
        return { type: 'web-search', result };
      }
      case 'host-tools.toggle': {
        await this.toggleHostTool(operation.toolName as HostToolName, operation.enabled);
        return { type: 'host-tools.toggle', enabled: operation.enabled };
      }
      case 'host-tools.configure': {
        await this.configureHostTools(operation.tools as Partial<Record<HostToolName, boolean>>);
        return { type: 'host-tools.configure', configured: true };
      }
      case 'catalog': {
        const applying = operation.operation.type === 'skills.apply';
        if (applying && owner.skillsApplying) throw new ProjectionError(409, 'CATALOG_CONFLICT', 'Skill application is already active');
        if (applying) owner.skillsApplying = true;
        try {
          const result = await owner.catalogs.operation(operation.operation, operation.revision);
          if (operation.operation.type === 'skills.apply' && result.type === 'skills.applied' && result.result.outcome === 'applied') owner.emit([{ timestamp: Date.now(), event: { type: 'catalog.updated', catalog: { kind: 'skills', state: owner.catalogs.skills.read(operation.operation.sources) } } }]);
          if (operation.operation.type === 'catalog.settings.apply') owner.syncTodoAutoClear();
          return { type: 'catalog', result };
        } finally { if (applying) owner.skillsApplying = false; }
      }
      case 'btw.ask':
      case 'btw.cancel':
      case 'btw.branch':
      case 'turn.diff':
        return runBranchOperation(owner, operation);
      case 'subagent.steer':
      case 'subagent.cancel':
      case 'subagent.revive':
      case 'subagents.list':
      case 'subagents.transcript':
      case 'subagents.tree-cost':
        return runSubagentOperation(owner, operation);
      case 'loop.stop': {
        owner.loop.stop();
        return { type: 'loop.stop', stopped: true };
      }
      case 'command': {
        return executeSessionCommand(owner, operation);
      }
      case 'usage.stats': case 'usage.tools':
        throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'Historical usage reads belong to the cold usage worker');
      case 'mcp.configuration.read':
        throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'Configuration hydration belongs to the workspace worker');
      case 'judgment':
        throw new ProjectionError(400, 'UNSUPPORTED_CAPABILITY', 'Stateless judgments belong to the workspace worker');
      case 'mcp': return this.mcpResult(operation.operation);
      case 'shell':
        return { type: 'shell', result: await owner.shell.operation(operation.operation) };
      case 'completion':
        return { type: 'completion', result: await owner.completion.operation(operation.operation) };
      case 'steer':
      case 'follow-up':
      case 'prompt':
      case 'abort':
        return runPromptOperation(owner, operation);
      case 'approval.resolve':
        if (!owner.interaction.resolveApproval(operation.approvalId, operation.decision)) throw new ProjectionError(404, 'APPROVAL_NOT_FOUND', 'Approval request is not pending');
        return { type: 'approval.resolve', resolved: true };
      case 'question.resolve': {
        if (!owner.interaction.resolveQuestion(operation.questionId, operation.action, operation.response)) throw new ProjectionError(404, 'QUESTION_NOT_FOUND', 'Question request is not pending');
        return { type: 'question.resolve', resolved: true };
      }
      case 'history':
        await owner.binding;
        return { type: 'history', history: owner.projection.history(operation.request) };
      case 'branch':
        return selectBranch(owner, operation.request);
      case 'tools.catalog': {
        const toolInfos = owner.session.getAllToolInfos();
        const tools = toolInfos.map((info) => {
          const tool = owner.session.getToolByName(info.name);
          const tier = tool ? resolveToolTier(tool, {}) : 'exec';
          const label = (typeof tool?.label === 'string' && tool.label) ? tool.label : info.name;
          const description = (typeof tool?.description === 'string' && tool.description) ? tool.description : (info.description || '');
          return {
            name: info.name,
            label,
            description,
            tier,
            availability: true,
          };
        });
        return {
          type: 'tools.catalog',
          catalog: {
            sessionId: owner.sessionId,
            tools,
          },
        };
      }
      case 'delete.prepare':
        if (owner.preparation || owner.projection.activeRun()) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
        await owner.bind();
        return { type: 'delete.prepare', sessionFile: owner.sessionFile };
    }
    throw new ProjectionError(400, 'INVALID_REQUEST', 'Unsupported worker operation');
  }

  async close(): Promise<void> {
    const owner = this.runtime;
    if (owner.closed) return;
    owner.closed = true;
    owner.permissionBridge.close();
    owner.session.settings.stopWatching();
    owner.session.settings.releaseWatching();
    owner.subagentProjector.settleSubagentsForClose();
    owner.cancelTodoAutoClearTimer();
    owner.pendingTitleInput = undefined;
    await owner.stopAutoTitle();
    owner.suggestionDriver.cancel();
    owner.interaction.close();
    // Close the MCP owner first: it disconnects staged transports, so a pending
    // 30 s handshake settles instead of stalling this worker's 5 s shutdown.
    const mcpClosing = owner.mcp?.close();
    try { await this.mcpStartup; } catch { /* its failure is already reported as a runtime failure */ }
    try {
      await owner.btw.close();
      await owner.catalogs.close();
      try { await owner.preparation; } catch { /* The operation reports preparation failure to its caller. */ }
      owner.modeController.stopForHostAbort();
      await owner.session.abort({ reason: USER_INTERRUPT_LABEL });
      await owner.promptTask;
      await owner.planReviewTask;
      await owner.bind();
      for (const tan of owner.activeTanSessions.values()) {
        try { await tan.dispose(); } catch {
          // Suppress disposal errors during worker teardown
        }
      }
      owner.activeTanSessions.clear();
    } finally {
      this.unsubscribe();
      owner.titleUnsubscribe();
      owner.session.agent.prepareQueuedMessages = owner.nativeQueuedPreparation;
      try {
        try { await owner.completion.close(); }
        finally {
          await Promise.allSettled([...this.operations]);
          try { await owner.shell.close(); } finally { await mcpClosing; }
        }
      } finally {
        owner.session.setClientBridge(undefined);
        try { await owner.session.dispose(); } finally { owner.authStorage.close(); }
      }
    }
  }

  hasDraft(): boolean { return this.runtime.hasDraft(); }
  setDraft(present: boolean): void { this.runtime.setDraft(present); }
}
