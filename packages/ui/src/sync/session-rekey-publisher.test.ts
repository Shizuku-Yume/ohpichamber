import { afterEach, describe, expect, test } from 'bun:test';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { registerWorkspaceDirectory, resolveWorkspaceDirectory } from '@/stores/globalSessions';
import { useSessionUIStore } from './session-ui-store';
import { mergePublishedRecord, publishSessionRecord } from './session-publisher';
import { installSessionList } from './event-reducer';
import { resetSessionRekeyRegistry } from './session-rekey-registry';
import { installHarness } from './session-ui-store-test-harness';

const h = installHarness();
afterEach(() => resetSessionRekeyRegistry());
const { hostSession } = h;

const WORKSPACE_ID = 'workspace-a';
const DIR = '/repo';
const OLD_ID = 'ses_pre_branch';
const NEW_ID = 'ses_minted_branch';

const seedRekeyedSession = (sessionId: string) => {
  const session = hostSession(sessionId, WORKSPACE_ID);
  registerWorkspaceDirectory(session.workspaceId, DIR);
  useGlobalSessionsStore.getState().upsertSession(session);
  h.manager.ensureChild(DIR, { bootstrap: false });
  h.manager.children.get(DIR)!.setState({ session: [session] });
  return session;
};

const rowsFor = (sessionId: string) =>
  h.manager.children.get(DIR)!.getState().session.filter((row) => row.sessionId === sessionId);

describe('rekey through the session publisher', () => {
  test('the minted id lands in the global and directory stores and the retired id leaves both', () => {
    seedRekeyedSession(OLD_ID);
    useSessionUIStore.setState({ currentSessionId: OLD_ID, currentSessionDirectory: DIR });

    useSessionUIStore.getState().rekeySession(OLD_ID, NEW_ID, DIR);

    expect(useGlobalSessionsStore.getState().entityById.get(NEW_ID)).toMatchObject({
      sessionId: NEW_ID, rootSessionId: NEW_ID, workspaceId: WORKSPACE_ID,
    });
    expect(useGlobalSessionsStore.getState().entityById.get(NEW_ID)?.parentSessionId).toBeUndefined();
    expect(useGlobalSessionsStore.getState().entityById.get(OLD_ID)).toBeUndefined();
    expect(rowsFor(NEW_ID)).toHaveLength(1);
    expect(rowsFor(NEW_ID)[0]).toMatchObject({ sessionId: NEW_ID, rootSessionId: NEW_ID });
    expect(rowsFor(OLD_ID)).toHaveLength(0);
    // The removal is a recorded mutation on the directory store, not a silent
    // row drop: discovery's revision gate must treat the id as deleted rather
    // than never seen.
    expect(h.manager.children.get(DIR)!.getState().sessionDeletedRevision?.[OLD_ID]).toBeDefined();
  });

  test('the minted row carries merged metadata rather than a stale copy', () => {
    const seeded = seedRekeyedSession(OLD_ID);
    useSessionUIStore.setState({ currentSessionId: OLD_ID, currentSessionDirectory: DIR });
    // A metadata patch lands on the holders ahead of the rekey, advancing the
    // family past the copy the rekey started from.
    publishSessionRecord(
      { childStores: h.manager, globalSessions: useGlobalSessionsStore },
      { ...seeded, metadata: { isPinned: true }, metadataRevision: '2' },
      { directory: DIR },
    );

    useSessionUIStore.getState().rekeySession(OLD_ID, NEW_ID, DIR);

    for (const record of [rowsFor(NEW_ID)[0], useGlobalSessionsStore.getState().entityById.get(NEW_ID)]) {
      expect(record).toMatchObject({ metadata: { isPinned: true }, metadataRevision: '2' });
    }
  });

  test('a late upsert for the retired id does not resurrect it in either store', () => {
    const seeded = seedRekeyedSession(OLD_ID);
    useSessionUIStore.setState({ currentSessionId: OLD_ID, currentSessionDirectory: DIR });

    useSessionUIStore.getState().rekeySession(OLD_ID, NEW_ID, DIR);

    // A metadata read for the retired id was in flight when the rekey landed;
    // the upsert it derives applies the same merge-then-publish precedence
    // every other write follows. The minted row already carries the merged
    // runtime head, so the publish must not reinstall the retired row beside
    // it or advance its stale fields over the minted record.
    const staleUpsert = mergePublishedRecord(
      { childStores: h.manager, globalSessions: useGlobalSessionsStore },
      seeded,
    );
    expect(staleUpsert.sessionId).toBe(OLD_ID);
    publishSessionRecord(
      { childStores: h.manager, globalSessions: useGlobalSessionsStore },
      staleUpsert,
      { directory: DIR },
    );

    expect(rowsFor(OLD_ID)).toHaveLength(0);
    expect(useGlobalSessionsStore.getState().entityById.get(OLD_ID)).toBeUndefined();
    expect(useGlobalSessionsStore.getState().entityById.get(NEW_ID)).toBeDefined();
  });

  test('a session list that carries the retired id again makes it publishable', () => {
    const seeded = seedRekeyedSession(OLD_ID);
    useSessionUIStore.setState({ currentSessionId: OLD_ID, currentSessionDirectory: DIR });
    useSessionUIStore.getState().rekeySession(OLD_ID, NEW_ID, DIR);

    const child = h.manager.children.get(DIR)!;
    child.setState(installSessionList(child.getState(), [...child.getState().session, seeded]));
    publishSessionRecord(
      { childStores: h.manager, globalSessions: useGlobalSessionsStore },
      seeded,
      { directory: DIR },
    );

    expect(useGlobalSessionsStore.getState().entityById.get(OLD_ID)).toBeDefined();
    expect(useGlobalSessionsStore.getState().entityById.get(NEW_ID)).toBeDefined();
    expect(rowsFor(OLD_ID)).toHaveLength(1);
  });

  test('a rekey resolves the owning directory even without a hint or selection', () => {
    seedRekeyedSession(OLD_ID);
    useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null });

    useSessionUIStore.getState().rekeySession(OLD_ID, NEW_ID, null);

    // The retired row itself names its owning directory, so the minted record
    // still lands in every holder even when the caller passes no hint.
    expect(useGlobalSessionsStore.getState().entityById.get(OLD_ID)).toBeUndefined();
    expect(useGlobalSessionsStore.getState().entityById.get(NEW_ID)).toBeDefined();
    expect(rowsFor(OLD_ID)).toHaveLength(0);
    expect(rowsFor(NEW_ID)).toHaveLength(1);
  });

  test('workspace resolution keeps the minted row in its owning directory', () => {
    seedRekeyedSession(OLD_ID);
    useSessionUIStore.setState({ currentSessionId: OLD_ID, currentSessionDirectory: DIR });

    useSessionUIStore.getState().rekeySession(OLD_ID, NEW_ID, DIR);

    expect(resolveWorkspaceDirectory(WORKSPACE_ID)).toBe(DIR);
    expect(useSessionUIStore.getState().getDirectoryForSession(NEW_ID)).toBe(DIR);
  });
});
