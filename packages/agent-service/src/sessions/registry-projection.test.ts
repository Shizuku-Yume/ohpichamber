import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { SessionJournal } from '../projection/journal.ts';
import { WorkerRegistry } from '../supervisor/workers.ts';
import { rememberPrivateRoots, WorkerProjection } from '../worker/projection.ts';
import { SessionRegistry, type SessionWorkspaceScope } from './registry.ts';

async function writeSession(scope: SessionWorkspaceScope, runId: string) {
  const { cwd, agentDirectory, workspaceId, projectId } = scope;
  const manager = SessionManager.create(cwd, SessionManager.getDefaultSessionDir(cwd, agentDirectory));
  try {
    await manager.ensureOnDisk();
    await rememberPrivateRoots(manager, scope);
    const sessionId = manager.getSessionId();
    const projection = new WorkerProjection(manager, sessionId);
    const journal = new SessionJournal({
      sessionId, rootSessionId: sessionId, projectId, workspaceId, displayPath: '.',
    }, projection.seed());
    const message = { role: 'user' as const, content: `${runId}: ${agentDirectory}/note`, timestamp: 1 };
    const started = journal.append(projection.beginRun(runId, 1));
    const opened = journal.append(projection.consume({ type: 'message_start', message }));
    const closed = journal.append(projection.consume({ type: 'message_end', message }));
    manager.appendMessage(message);
    projection.bindPending();
    projection.requestCancel(runId);
    const settled = journal.append(projection.completeRun(Date.now()));
    const events = [...started, ...opened, ...closed, ...settled];
    expect(events.map(event => event.sequence)).toEqual(events.map((_, index) => String(index + 1)));
    expect(events.at(-1)?.type).toBe('run.cancelled');
    expect(projection.consume({ type: 'agent_end', messages: [message] })).toEqual([]);
    expect(projection.failRun('late outcome', Date.now())).toEqual([]);
    expect(journal.run(runId)?.status).toBe('cancelled');
    expect(journal.snapshot().session.headSequence).toBe(String(events.length));
    journal.close();
    await manager.flush();
    return sessionId;
  } finally {
    await manager.close();
  }
}

test('same-workspace agent directories restore only their own ordered, settled projection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'registry-projection-'));
  const cwd = join(root, 'workspace');
  const workers = new WorkerRegistry({ workerEntrypoint: 'unused-test-worker' });
  const registry = new SessionRegistry(join(root, 'state'), workers);
  try {
    await mkdir(cwd);
    await registry.initialize();
    const records = [];
    for (const id of ['one', 'two']) {
      const scope = { projectId: 'project', workspaceId: 'workspace', cwd, agentDirectory: join(root, id), agentDirectoryId: id };
      await mkdir(scope.agentDirectory);
      records.push({ scope, id, sessionId: await writeSession(scope, id) });
    }
    for (const { scope, sessionId } of records) {
      const listed = await registry.list(scope);
      expect(listed.errors).toEqual([]);
      expect(listed.items.map(item => item.sessionId)).toEqual([sessionId]);
    }
    for (const { id, sessionId } of records) {
      const history = await registry.history({ sessionId });
      const snapshot = await registry.snapshot(sessionId);
      expect(history.turns).toHaveLength(1);
      expect(history.turns[0]).toMatchObject({ runId: id, status: 'cancelled' });
      expect(snapshot.turns).toEqual(history.turns);
      expect(snapshot.messages).toEqual(history.messages);
      expect(history.messages[0]?.parts[0]).toMatchObject({ type: 'text', content: `${id}: [agent-directory]/note` });
    }
    expect(workers.list()).toEqual([]);
  } finally {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  }
});
