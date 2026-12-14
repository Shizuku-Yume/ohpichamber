import React from 'react';
import { create } from 'zustand';
import type { Session } from '@ohpichamber/agent-contract';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { withUserWorkState } from '@/lib/pinnedInWork';
import type { SessionWork } from '@/lib/sessionWorkMetadata';
import { setSessionWorkState } from '@/sync/session-metadata-actions';

type Rename = { kind: 'rename'; title: string };
type Work = { kind: 'work'; state: SessionWork['state']; at: number };
type Edit = Rename | Work | { kind: 'remove' };
type Row = { rename?: Rename; work?: Work; removals: number };
type Pending = {
  current: () => boolean;
  rows: ReadonlyMap<string, Row>;
  removals: number;
};

const empty: Pending = { current: () => true, rows: new Map(), removals: 0 };
const usePending = create<Pending>(() => empty);
const active = (pending: Pending): Pending => pending.current() ? pending : empty;

export async function withSidebarEdit<T>(ids: readonly string[], edit: Edit, write: () => Promise<T>): Promise<T> {
  const current = captureRuntimeInstance();
  const update = (begin: boolean) => {
    usePending.setState((state) => {
      const pending = active(state);
      if (!current()) return pending;
      const rows = new Map(pending.rows);
      const delta = begin ? 1 : -1;
      for (const id of ids) {
        const row = { removals: 0, ...rows.get(id) };
        if (edit.kind === 'remove') row.removals += delta;
        else if (!begin) {
          if (row[edit.kind] !== edit) continue;
          delete row[edit.kind];
        } else if (edit.kind === 'rename') row.rename = edit;
        else row.work = edit;
        if (row.removals || row.rename || row.work) rows.set(id, row);
        else rows.delete(id);
      }
      return rows.size ? { current, rows, removals: pending.removals + (edit.kind === 'remove' ? delta : 0) } : empty;
    });
  };
  update(true);
  try {
    return await write();
  } finally {
    update(false);
  }
}

export const setSidebarSessionWorkState: typeof setSessionWorkState = (id, directory, state) => (
  withSidebarEdit([id], { kind: 'work', state, at: Date.now() }, () => setSessionWorkState(id, directory, state))
);

export const useSidebarRemovalPending = () => usePending((state) => active(state).removals > 0);

const preview = (session: Session, row?: Row): Session => {
  if (!row?.rename && !row?.work) return session;
  return {
    ...session,
    title: row.rename?.title ?? session.title,
    metadata: row.work ? withUserWorkState(session.metadata ?? {}, row.work.state, row.work.at) : session.metadata,
  };
};

export const useSidebarSession = (session: Session): Session => {
  const edit = usePending((state) => active(state).rows.get(session.sessionId));
  return React.useMemo(() => preview(session, edit), [edit, session]);
};

export const useSidebarSessions = (sessions: Session[]): Session[] => {
  const rows = usePending((state) => active(state).rows);
  return React.useMemo(() => {
    if (!rows.size || !sessions.some((session) => rows.has(session.sessionId))) return sessions;
    const shown: Session[] = [];
    for (const session of sessions) {
      const row = rows.get(session.sessionId);
      if (!row?.removals) shown.push(preview(session, row));
    }
    return shown;
  }, [rows, sessions]);
};
