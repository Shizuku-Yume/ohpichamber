import { describe, expect, test } from 'bun:test';

import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import { resolveProjectContextOwner } from './useProjectContextOwner';

const projects = [
  { id: 'ohpichamber', path: '/workspace/ohpichamber', label: 'OhPiChamber' },
];

describe('resolveProjectContextOwner', () => {
  test('resolves a managed chat directory to the Chats root instead of the active project', () => {
    const owner = resolveProjectContextOwner({
      projects,
      worktreesByProject: new Map(),
      directory: '/Users/test/.config/ohpichamber/chats/2026-08-27/session-a',
      activeProjectId: 'ohpichamber',
      chatDraftOpen: false,
      chatDraftTarget: 'project',
      chatsRoot: '/Users/test/.config/ohpichamber/chats',
    });

    expect(owner).toEqual({
      id: CHAT_DRAFT_PROJECT_ID,
      path: '/Users/test/.config/ohpichamber/chats',
    });
  });

  test('resolves a worktree session to its owning project', () => {
    const owner = resolveProjectContextOwner({
      projects,
      worktreesByProject: new Map([
        ['/workspace/ohpichamber', [{
          path: '/workspace/ohpichamber-feature',
          projectDirectory: '/workspace/ohpichamber',
          branch: 'feature',
          label: 'feature',
        }]],
      ]),
      directory: '/workspace/ohpichamber-feature',
      activeProjectId: null,
      chatDraftOpen: false,
      chatDraftTarget: 'project',
      chatsRoot: '/Users/test/.config/ohpichamber/chats',
    });

    expect(owner).toEqual({ id: 'ohpichamber', path: '/workspace/ohpichamber' });
  });

  test('returns null for a recognized directory that owns nothing, instead of borrowing the active project', () => {
    const owner = resolveProjectContextOwner({
      projects,
      worktreesByProject: new Map(),
      directory: '/some/other/project',
      activeProjectId: 'ohpichamber',
      chatDraftOpen: false,
      chatDraftTarget: 'project',
      chatsRoot: '/Users/test/.config/ohpichamber/chats',
    });

    expect(owner).toBeNull();
  });

  test('falls back to the active project only when there is no directory at all', () => {
    const owner = resolveProjectContextOwner({
      projects,
      worktreesByProject: new Map(),
      directory: null,
      activeProjectId: 'ohpichamber',
      chatDraftOpen: false,
      chatDraftTarget: 'project',
      chatsRoot: '/Users/test/.config/ohpichamber/chats',
    });

    expect(owner).toEqual({ id: 'ohpichamber', path: '/workspace/ohpichamber' });
  });

  test('never falls back to the first project when the active project is unknown', () => {
    const owner = resolveProjectContextOwner({
      projects,
      worktreesByProject: new Map(),
      directory: null,
      activeProjectId: 'missing-project',
      chatDraftOpen: false,
      chatDraftTarget: 'project',
      chatsRoot: '/Users/test/.config/ohpichamber/chats',
    });

    expect(owner).toBeNull();
  });
});

describe('resolvePlanRequestOwner', () => {
  test('takes the asking session directory owner, else the registered project with that storage id', async () => {
    const { useProjectsStore } = await import('@/stores/useProjectsStore');
    const { resolveProjectContextId } = await import('@/lib/projectContextApi');
    const { resolvePlanRequestOwner } = await import('./useProjectContextOwner');
    const other = { id: 'other', path: '/workspace/other', label: 'Other' };
    useProjectsStore.setState({ projects: [...projects, other] });
    const ohpichamberId = resolveProjectContextId(projects[0]);

    expect(resolvePlanRequestOwner('/workspace/ohpichamber/packages/ui', ohpichamberId))
      .toEqual({ id: 'ohpichamber', path: '/workspace/ohpichamber' });
    // The agent named another project than the one its session works in.
    expect(resolvePlanRequestOwner('/workspace/ohpichamber', resolveProjectContextId(other)))
      .toEqual({ id: 'other', path: '/workspace/other' });
    expect(resolvePlanRequestOwner('/workspace/ohpichamber', 'path_unknown')).toBeNull();
  });
});
