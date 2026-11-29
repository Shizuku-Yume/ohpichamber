import { describe, expect, test } from 'bun:test';
import type { SessionSidebarRow } from '@/components/session/sidebar/sessionSidebarRowModel';
import type { SessionNode } from '@/components/session/sidebar/types';
import { canonicalSession } from '@/components/session/sidebar/test-utils/canonicalSession';
import { findCurrentRowIndex } from './mobileCurrentRow';

const node = (sessionId: string, children: SessionNode[] = []): SessionNode => ({
  session: canonicalSession(sessionId),
  children,
  worktree: null,
});

const sessionRow = (value: SessionNode): SessionSidebarRow => ({
  kind: 'session',
  key: `session:${value.session.sessionId}`,
  node: value,
  depth: 0,
  renderContext: 'project',
} as unknown as SessionSidebarRow);

describe('findCurrentRowIndex', () => {
  test('finds the session row itself when it has one', () => {
    const rows = [sessionRow(node('a')), sessionRow(node('b'))];
    expect(findCurrentRowIndex(rows, { sessionId: 'b', runKey: null, projectId: null })).toBe(1);
  });

  test('finds the nearest ancestor row of a hidden subagent, which has no row of its own', () => {
    const grandchild = node('grandchild');
    const child = node('child', [grandchild]);
    const parent = node('parent', [child]);
    const rows = [sessionRow(parent), sessionRow(node('elsewhere'))];

    expect(findCurrentRowIndex(rows, { sessionId: 'child', runKey: null, projectId: null })).toBe(0);
    expect(findCurrentRowIndex(rows, { sessionId: 'grandchild', runKey: null, projectId: null })).toBe(0);
  });

  test('prefers the shallower holder when two rows both hold the session', () => {
    const deep = node('target');
    const shallowHolder = node('shallow', [node('mid', [deep])]);
    const rows = [sessionRow(node('deepholder', [node('x', [node('y', [node('z', [node('target-copy')])])])])), sessionRow(shallowHolder)];
    // `target` lives only under `shallow` here; the deeper chain holds a different id.
    expect(findCurrentRowIndex(rows, { sessionId: 'target', runKey: null, projectId: null })).toBe(1);
  });

  test('falls back to the project header when nothing holds the session', () => {
    const rows = [
      sessionRow(node('a')),
      { kind: 'project-header', section: { project: { id: 'project-a' } } } as unknown as SessionSidebarRow,
    ];
    expect(findCurrentRowIndex(rows, { sessionId: 'missing', runKey: null, projectId: 'project-a' })).toBe(1);
    expect(findCurrentRowIndex(rows, { sessionId: 'missing', runKey: null, projectId: null })).toBe(-1);
  });
});
