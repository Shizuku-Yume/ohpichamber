import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAgentSession } from '@oh-my-pi/pi-coding-agent/sdk';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { executeAcpBuiltinSlashCommand, isAllowedBuiltinCommand, isReadOnlyBuiltinCommand, parseSlashCommand } from './builtin-commands.ts';
import type { SlashCommandRuntime } from '@oh-my-pi/pi-coding-agent/slash-commands/types';
import type { Subagent } from '@ohpichamber/agent-contract';
import { parseGeneratedRule, sanitizeRuleName } from '@oh-my-pi/pi-coding-agent/modes/controllers/omfg-rule';
import { runCleanse, type CleanseRunUi } from '@oh-my-pi/pi-coding-agent/cleanse/index';
import type { WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import { formatModelString } from '@oh-my-pi/pi-coding-agent/config/model-resolver';
import type { SessionRuntime } from './session-runtime.ts';

type CommandOwner = Pick<SessionRuntime,
  | 'preparation' | 'projection' | 'session' | 'loop' | 'cwd' | 'emit' | 'sessionId' | 'liveSubagents'
  | 'sessionFile' | 'authStorage' | 'activeTanSessions' | 'advisorActive' | 'binding' | 'syncTodoAutoClear'
>;

export async function executeSessionCommand(
  owner: CommandOwner,
  operation: Extract<WorkerOperation, { type: 'command' }>,
): Promise<WorkerOperationResult> {
  const parsed = parseSlashCommand(operation.text);
  if (!parsed || !isAllowedBuiltinCommand(parsed.name)) throw new ProjectionError(400, 'INVALID_REQUEST', 'Slash command is not allowed');
  const active = owner.preparation || owner.projection.activeRun() || owner.session.isRunActive;
  if (active && !isReadOnlyBuiltinCommand(parsed.name)) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
  if (active && parsed.name === 'jobs' && parsed.args.startsWith('kill')) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
  if (active && parsed.name === 'usage' && parsed.args.startsWith('reset')) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
  if (active && parsed.name === 'todo' && parsed.args) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
  if (parsed.name === 'loop') {
    try {
      return { type: 'command', output: owner.loop.applyCommand(parsed.args) };
    } catch (error) {
      throw new ProjectionError(400, 'INVALID_REQUEST', error instanceof Error ? error.message : String(error));
    }
  }
  if (parsed.name === 'omfg') {
    const complaint = parsed.args.trim();
    if (!complaint) throw new ProjectionError(400, 'INVALID_REQUEST', 'Usage: /omfg <complaint>');
    const promptText = `The user is frustrated about recurring agent behavior:\n"${complaint}"\nAuthor ONE Time Traveling Stream Rule (TTSR) in JSON format with fields: name, description, scope, condition, body.`;
    let replyText = '';
    try {
      const result = await owner.session.runEphemeralTurn({ promptText });
      replyText = result.replyText;
    } catch (error) {
      throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', `TTSR rule synthesis model turn failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const parsedRule = parseGeneratedRule(replyText);
    if ('error' in parsedRule) {
      throw new ProjectionError(400, 'INVALID_REQUEST', `Model did not return a valid TTSR rule: ${parsedRule.error}`);
    }
    const ruleName = sanitizeRuleName(parsedRule.rule.name);
    if (!ruleName) {
      throw new ProjectionError(400, 'INVALID_REQUEST', 'Synthesized TTSR rule has an invalid name');
    }
    const rulePath = join(owner.cwd, '.omp', 'rules', `${ruleName}.md`);
    await mkdir(dirname(rulePath), { recursive: true });
    await writeFile(rulePath, parsedRule.fileContent, 'utf8');
    await owner.session.refreshSkillsAndCommands();
    return { type: 'command', output: `Synthesized TTSR rule "${ruleName}" in .omp/rules/${ruleName}.md` };
  }
  if (parsed.name === 'cleanse') {
    const activeCheckers: string[] = [];
    const completedCheckers: string[] = [];
    const repairedFiles: string[] = [];
    let diagnosticsCount = 0;

    const emitCleanse = (status: 'discovering' | 'repairing' | 'verifying' | 'completed' | 'failed' | 'cancelled') => {
      owner.emit([{
        timestamp: Date.now(),
        transient: true,
        event: {
          type: 'cleanse.progress',
          status,
          activeCheckers: [...activeCheckers],
          completedCheckers: [...completedCheckers],
          repairedFiles: [...repairedFiles],
          diagnosticsCount,
        },
      }]);
    };

    emitCleanse('discovering');

    const ui: CleanseRunUi = {
      board: {
        interactive: false,
        log: () => { },
        phase: () => { },
        checkerStarted: checker => {
          if (!activeCheckers.includes(checker.label)) activeCheckers.push(checker.label);
          emitCleanse('discovering');
        },
        checkerFinished: check => {
          const idx = activeCheckers.indexOf(check.label);
          if (idx !== -1) activeCheckers.splice(idx, 1);
          if (!completedCheckers.includes(check.label)) completedCheckers.push(check.label);
          diagnosticsCount += check.diagnostics?.length ?? 0;
          emitCleanse('discovering');
        },
        repairFinished: () => {
          emitCleanse('verifying');
        },
        agentStarted: (name, assignment) => {
          const files = assignment.groups.map(g => g.file).filter((f): f is string => Boolean(f));
          for (const f of files) {
            if (!repairedFiles.includes(f)) repairedFiles.push(f);
          }
          const subagentId = `Cleanse-${name}`;
          const subagent: Subagent = {
            subagentId,
            parentSessionId: owner.sessionId,
            childSessionId: subagentId,
            role: 'cleanse-repair',
            status: 'running',
          };
          owner.liveSubagents.set(subagentId, subagent);
          owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent } }]);
          emitCleanse('repairing');
        },
        agentProgress: (name, progress) => {
          const subagentId = `Cleanse-${name}`;
          const existing = owner.liveSubagents.get(subagentId);
          if (existing) {
            const updated: Subagent = {
              ...existing,
              tokens: (progress as { tokens?: number })?.tokens ?? existing.tokens,
              activeTool: (progress as { activeTool?: string })?.activeTool ?? existing.activeTool,
            };
            owner.liveSubagents.set(subagentId, updated);
            owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent: updated } }]);
          }
        },
        agentFinished: (outcome, _assignment) => {
          const subagentId = `Cleanse-${outcome.name}`;
          const existing = owner.liveSubagents.get(subagentId);
          if (existing) {
            const finalized: Subagent = {
              ...existing,
              status: outcome.success ? 'completed' : 'failed',
            };
            owner.liveSubagents.set(subagentId, finalized);
            owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent: finalized } }]);
          }
          emitCleanse('repairing');
        },
        close: () => { },
      },
      print: () => { },
      printError: () => { },
    };

    const abortController = new AbortController();
    const modelSelector = owner.session.model ? formatModelString(owner.session.model) : undefined;
    try {
      const result = await runCleanse({
        all: true, maxAgents: 4, model: modelSelector,
      }, ui, abortController.signal);
      const finalStatus = result.status === 'cancelled' ? 'cancelled' : 'completed';
      emitCleanse(finalStatus);
      return {
        type: 'command',
        output: `Cleanse diagnostics: ${result.report.checks.length} check(s) executed, ${result.report.diagnostics.length} diagnostic(s) detected across ${repairedFiles.length} file(s).`,
      };
    } catch (error) {
      emitCleanse('failed');
      throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', `Cleanse execution failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (parsed.name === 'tan') {
    const work = parsed.args.trim();
    if (!work) throw new ProjectionError(400, 'INVALID_REQUEST', 'Usage: /tan <work>');
    const sessionDir = owner.sessionFile.slice(0, -6);
    const cloneId = `Tan-${randomUUID().slice(0, 8)}`;
    const cloneFile = join(sessionDir, `${cloneId}.jsonl`);
    try {
      const cloneManager = await SessionManager.forkFrom(owner.sessionFile, owner.cwd, sessionDir, undefined, {
        copyArtifacts: false,
        suppressBreadcrumb: true,
        sessionFile: cloneFile,
        resetInheritedCost: true,
        repairInterruptedTail: true,
      });
      const cloneSessionId = cloneManager.getSessionId() ?? cloneId;
      const created = await createAgentSession({
        cwd: owner.cwd,
        sessionManager: cloneManager,
        model: owner.session.model,
        systemPrompt: [...owner.session.systemPrompt],
        toolNames: owner.session.getEnabledToolNames(),
        mountedToolNames: owner.session.getMountedToolCommandNames(),
        modelRegistry: owner.session.modelRegistry,
        authStorage: owner.authStorage,
        settings: owner.session.settings,
        hasUI: false,
        enableMCP: false,
        disableExtensionDiscovery: true,
        cacheWarming: 'off',
        agentId: cloneId,
        agentDisplayName: 'tan',
        tanFork: true,
      });
      const subagent: Subagent = {
        subagentId: cloneId,
        parentSessionId: owner.sessionId,
        childSessionId: cloneSessionId,
        role: 'tan-worker',
        status: 'running',
        description: work,
      };
      owner.liveSubagents.set(cloneId, subagent);
      owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent } }]);

      let finalized = false;
      let unsubscribeTan: (() => void) | undefined;
      const finalize = async (finalStatus: 'completed' | 'failed' | 'cancelled') => {
        if (finalized) return;
        finalized = true;
        if (unsubscribeTan) {
          unsubscribeTan();
          unsubscribeTan = undefined;
        }
        owner.activeTanSessions.delete(cloneId);
        const current = owner.liveSubagents.get(cloneId);
        if (current && current.status === 'running') {
          const updated: Subagent = {
            ...current,
            status: finalStatus,
          };
          owner.liveSubagents.set(cloneId, updated);
          owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent: updated } }]);
        }
        try {
          await created.session.dispose();
        } catch {
          // Best-effort session disposal on finalization
        }
      };

      owner.activeTanSessions.set(cloneId, {
        session: created.session,
        abort: async () => {
          try { await created.session.abort(); } catch {
            // Suppress abort rejection on cancel
          }
          await finalize('cancelled');
        },
        dispose: async () => {
          await finalize('cancelled');
        },
      });

      unsubscribeTan = created.session.subscribe(event => {
        const current = owner.liveSubagents.get(cloneId);
        if (!current || current.status !== 'running') return;
        if (event.type === 'tool_execution_start') {
          const updated: Subagent = {
            ...current,
            activeTool: event.toolName,
            turnCount: (current.turnCount ?? 0) + 1,
          };
          owner.liveSubagents.set(cloneId, updated);
          owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent: updated } }]);
        } else if (event.type === 'message_end' && event.message.role === 'assistant') {
          const usage = (event.message as { usage?: { total_tokens?: number } }).usage;
          if (usage?.total_tokens) {
            const updated: Subagent = {
              ...current,
              tokens: (current.tokens ?? 0) + usage.total_tokens,
            };
            owner.liveSubagents.set(cloneId, updated);
            owner.emit([{ timestamp: Date.now(), transient: true, event: { type: 'subagent.updated', subagent: updated } }]);
          }
        } else if (event.type === 'agent_end') {
          void finalize('completed');
        }
      });

      void created.session.prompt(work, { streamingBehavior: 'followUp' })
        .then(() => created.session.waitForRunEnd())
        .then(() => finalize('completed'))
        .catch(() => finalize('failed'));

      return { type: 'command', output: `Dispatched background clone for tangential work: "${work}" (cloneId: ${cloneId})` };
    } catch (error) {
      throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', `Background session clone dispatch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (parsed.name === 'advisor') {
    const args = parsed.args.trim();
    if (args === 'on') {
      const active = owner.session.setAdvisorEnabled(true);
      owner.advisorActive = active;
      return { type: 'command', output: active ? 'Advisor enabled.' : "Advisor setting enabled, but no model is assigned to the 'advisor' role." };
    }
    if (args === 'off') {
      owner.session.setAdvisorEnabled(false);
      owner.advisorActive = false;
      return { type: 'command', output: 'Advisor disabled.' };
    }
    if (args === 'status') {
      return { type: 'command', output: owner.session.formatAdvisorStatus() };
    }
    const active = owner.session.toggleAdvisorEnabled();
    owner.advisorActive = active;
    return { type: 'command', output: active ? 'Advisor enabled.' : 'Advisor disabled.' };
  }
  await owner.binding;
  if (parsed.name === 'clear') {
    const result = await owner.session.resetSessionContext();
    owner.session.sessionManager.beginTurnBudget(null, false);
    const dropped = result ? result.droppedCount : 0;
    const todoUpdate = owner.projection.syncTodosIfChanged(Date.now());
    if (todoUpdate) owner.emit([todoUpdate]);
    owner.syncTodoAutoClear();
    return { type: 'command', output: `Context reset — ${dropped} ${dropped === 1 ? 'message' : 'messages'} dropped; session continues.` };
  }
  const output: string[] = [];
  const runtime: SlashCommandRuntime = {
    session: owner.session,
    sessionManager: owner.session.sessionManager,
    settings: owner.session.settings,
    cwd: owner.cwd,
    output: (text: string) => { output.push(text); },
    // This surface has no ACP command list to re-advertise; the workspace catalog is Host-pulled.
    refreshCommands: () => { },
    reloadPlugins: async () => { await owner.session.refreshSkillsAndCommands(); },
  };
  const result = await executeAcpBuiltinSlashCommand(operation.text, runtime);
  if (result === false || 'prompt' in result) throw new ProjectionError(400, 'INVALID_REQUEST', 'Slash command cannot run as a builtin');
  const todoUpdate = owner.projection.syncTodosIfChanged(Date.now());
  if (todoUpdate) owner.emit([todoUpdate]);
  owner.syncTodoAutoClear();
  return { type: 'command', output: output.join('\n') };
}
