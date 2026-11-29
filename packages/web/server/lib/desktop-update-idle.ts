export type DesktopUpdateIdle = { state: 'idle' | 'busy' | 'unknown' };
type State = DesktopUpdateIdle['state'];

export type SessionStateReader = {
  getSessionStateSnapshot: () => Readonly<Record<string, { status: string }>>;
  getSessionActivitySnapshot: () => Readonly<Record<string, { type: string }>>;
  getPendingBlockingRequestsSnapshot: () => Readonly<Record<string, {
    approvals: readonly unknown[]; questions: readonly unknown[];
  }>>;
};

const LIVE_STATUSES = new Set(['running', 'waiting', 'starting', 'compacting']);
const TERMINAL_STATUSES = new Set(['idle', 'unavailable', 'completed', 'failed', 'cancelled']);

export function readSessionActivity(runtime: SessionStateReader): State {
  const sessions = runtime.getSessionStateSnapshot();
  const active = new Set<string>();
  for (const [id, phase] of Object.entries(runtime.getSessionActivitySnapshot())) {
    if (phase.type === 'busy' || phase.type === 'cooldown') active.add(id);
  }
  for (const [id, pending] of Object.entries(runtime.getPendingBlockingRequestsSnapshot())) {
    if (pending.approvals.length || pending.questions.length) active.add(id);
  }
  for (const [id, { status }] of Object.entries(sessions)) {
    if (LIVE_STATUSES.has(status)) active.add(id);
    else if (!TERMINAL_STATUSES.has(status) && !active.has(id)) return 'unknown';
  }
  return active.size ? 'busy' : 'idle';
}
