import { appendFileSync } from 'node:fs';

const send = message => { if (process.connected) process.send(message); };
const now = Date.now();

process.on('message', message => {
  const type = message?.type;
  if (!type) return;
  if (type === 'bootstrap' || type === 'completion.bootstrap' || type === 'usage.bootstrap') {
    if (process.env.WORKER_BOOTSTRAP_DUMP) appendFileSync(process.env.WORKER_BOOTSTRAP_DUMP, `${JSON.stringify(message)}\n`);
    if (message.type === 'bootstrap') {
      send({
        type: 'opened', workerGeneration: message.workerGeneration, sessionFile: `${process.cwd()}/session.jsonl`, seed: {
          createdAt: now, updatedAt: now, mode: { kind: 'main' },
          branch: { branchId: 'branch-fixture', branchVersion: '1', leafMessageId: null },
          turns: [], messages: [],
        }
      });
    }
    send({ type: 'ready', workerGeneration: message.workerGeneration });
    return;
  }
  if (type === 'operation') {
    if (message.operation?.type === 'mcp.configuration.read') {
      send({ type: 'mcp.configuration', workerGeneration: message.workerGeneration, commandId: message.commandId, configuration: null });
      return;
    }
    send({ type: 'operation.error', workerGeneration: message.workerGeneration, commandId: message.commandId, code: 'NOT_IMPLEMENTED', status: 501, detail: 'The bootstrap-dump fixture implements no operations' });
    return;
  }
  if (type === 'stop') process.exit(0);
});
process.on('disconnect', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));
