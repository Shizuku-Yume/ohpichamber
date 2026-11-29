import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { SessionActivityDuration } from '@/components/session/SessionActivityDuration';
import { SessionActivityIndicator } from '@/components/session/SessionActivityIndicator';
import { SessionReadMenuItem } from '@/components/session/SessionReadMenuItem';
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu';
import { toast } from '@/components/ui';
import { GuestIcon } from '@/components/layout/GuestRailIcon';
import { useGuestActions } from '@/hooks/useGuestSurfaces';
import { guestSessionActions, type GuestActionEntry } from '@/lib/guests/actions';
import { runGuestSessionAction } from '@/lib/guests/session-action';
import { useSessionMessageRecordsForExport } from '@/sync/use-sync';
import { useSessionAiRenameAction } from '@/components/session/useSessionAiRenameAction';
import { resolveTooltipBranchLabel, selectBlockingBadgeSessions } from '@/components/session/sidebar/sessions/sessionNodeItemUtils';
import { useShowsOpenHiddenSession } from '@/components/session/sidebar/sessions/useShowsOpenHiddenSession';
import { TimelineProjectName } from '@/components/session/sidebar/sessions/SessionTimelineRowBody';
import { useZoneProjectNames } from '@/components/session/sidebar/sessions/useZoneProjectNames';
import { useSessionRefLines } from '@/components/session/sidebar/sessions/useSessionRefLines';
import { refTintStyle } from '@/lib/source-control/prVisualState';
import { isMultiLineTimelineContext, isPinnedZoneRowKey, sessionExpansionKey, type SessionSidebarRow } from '@/components/session/sidebar/sessionSidebarRowModel';
import { isChatDirectoryPath } from '@/lib/chatDirectories';
import { normalizePath } from '@/lib/pathNormalization';
import { useI18n } from '@/lib/i18n';
import { TrackBlockedByPinItem } from '@/components/session/sidebar/sessions/TrackBlockedByPinItem';
import { isSessionPinned } from '@/lib/sessionPins';
import { isDoneSuggested } from '@/lib/sessionWorkMetadata';
import { getSessionGoal } from '@/lib/sessionGoalMetadata';
import { collectSessionWorkInWork } from '@/components/session/sidebar/works/sidebarWorks';
import { cn } from '@/lib/utils';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSessionDisplayStore } from '@/stores/useSessionDisplayStore';
import { useSessionPinnedStore } from '@/stores/useSessionPinnedStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionTurnActivity } from '@/sync/global-session-status';
import { findBlockingRequestTarget, openBlockingRequestTarget, type BlockingRequestKind } from '@/sync/blocking-request-target';
import { useHasSessionTurnDuration } from '@/sync/session-turn-duration';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionUnread } from '@/sync/session-unread';
import { getSessionDirectory } from '../mobileSessionFields';
import { MobileProjectIcon } from '../MobileProjectIcon';
import { MobileSessionRenameForm } from '../MobileSessionRenameForm';
import { MobileSessionGoalGlyph, MobileSessionPendingBadgeButtons, MobileSessionPendingBadges } from '../MobileSessionStateBadges';
import { MobileSessionRowActions, MobileSwipeActionsRow, ROW_ACTION_SLOT_WIDTH, ROW_ACTIONS_WIDTH } from '../MobileSessionSwipe';
import { mobileSessionTitleClass } from '../mobileSessionTitle';
import { usePendingRequests } from '../usePendingRequests';
import { renameMobileSession, runMobileSubtreeAction, selectMobileSession, toggleMobileSessionPin, toggleMobileSessionWork } from './mobileSessionActions';
import type { MobileTreeGeometry } from './mobileSidebarGeometry';
import { useMobileRowSwipe, useMobileSidebarActions, useMobileSidebarRowsStore } from './mobileSidebarState';
import { MobileRowMenu } from './MobileRowMenu';
import { MOBILE_ACTIVE_ROW_CLASS, MobileRowChevron, MobileSlotChevron, MobileTwoLineLayout } from './mobileRowParts';

import { useSessionRowGuestMarks } from '@/components/session/sidebar/sessions/useRowGuestMarks';
import { MobileGuestMarks } from './MobileGuestMarks';

type SessionRowModel = Extract<SessionSidebarRow, { kind: 'session' }>;



export const MobileSessionRow: React.FC<{
  row: SessionRowModel;
  geometry: MobileTreeGeometry;
  toggleParent: (key: string) => void;
}> = ({ row, geometry, toggleParent }) => {
  const { t } = useI18n();
  const actions = useMobileSidebarActions();
  const { node, depth } = row;
  const session = node.session;
  const directory = getSessionDirectory(session);
  const { revealed, armed, renaming } = useMobileRowSwipe(row.key);
  const title = session.title?.trim() || t('mobile.sessions.untitled');
  const aiRename = useSessionAiRenameAction(session.sessionId, directory, revealed || renaming);
  const isCurrent = useSessionUIStore((state) => state.currentSessionId === session.sessionId);
  // A run's overview covers the session, and then the run's row is the selected one.
  const runOverviewOpen = useUIStore((state) => state.runOverviewKey !== null);
  const active = isCurrent && !runOverviewOpen;
  const isUnread = useSessionUnread(session.sessionId);
  const turnActivity = useSessionTurnActivity(session.sessionId);
  const isStreaming = turnActivity !== null;
  const showUnread = !isStreaming && isUnread && !active;
  const hasActivityDuration = useHasSessionTurnDuration(session.sessionId, isStreaming);
  const showActivityDuration = (isStreaming || showUnread) && hasActivityDuration;
  const hasChildren = node.children.length > 0;
  const expanded = row.expanded === true;
  const showSubagentSessions = useSessionDisplayStore((state) => state.showSubagentSessions);
  const badgeDirectory = directory || normalizePath(row.groupDirectory ?? null);
  const familyIds = React.useMemo(
    () => {
      const aggregated = selectBlockingBadgeSessions(node, expanded, badgeDirectory, showSubagentSessions).map(({ sessionID }) => sessionID);
      return aggregated.length > 0 ? aggregated : [session.sessionId];
    },
    [badgeDirectory, expanded, node, session.sessionId, showSubagentSessions],
  );
  const pendingRequests = usePendingRequests(familyIds);
  const showsOpenHiddenSession = useShowsOpenHiddenSession(node, expanded, showSubagentSessions);
  const highlighted = active || showsOpenHiddenSession;
  const topLevel = !session.parentSessionId;
  const sessionWorkEnabled = useUIStore((state) => state.sessionWorkEnabled);
  const pinned = useSessionPinnedStore((state) => isSessionPinned(state.ids, directory || null, session.sessionId));
  const pinnedInWork = useSessionDisplayStore((state) => state.pinnedInWork);
  const ownsTrackableWork = sessionWorkEnabled && row.ownsWork && topLevel && !isChatDirectoryPath(directory);
  const pinBlocksWork = ownsTrackableWork && pinned && !pinnedInWork;
  const ownsWork = ownsTrackableWork && !pinBlocksWork;
  const sessionsInWork = React.useMemo(() => (ownsWork ? collectSessionWorkInWork(node) : []), [node, ownsWork]);
  const work = ownsWork
    ? { inWork: sessionsInWork.length > 0, onToggle: () => { void toggleMobileSessionWork(session, sessionsInWork, t); } }
    : undefined;
  const pin = topLevel && directory ? { pinned, onToggle: () => toggleMobileSessionPin(session, pinned, t) } : undefined;
  const inPinnedZone = isPinnedZoneRowKey(row.key);
  const showDoneHint = Boolean(work?.inWork) && !isStreaming && isDoneSuggested(session);
  const detailed = row.detailed === true || isMultiLineTimelineContext(row.renderContext);
  const project = useProjectsStore(React.useCallback(
    (state) => (detailed && row.renderContext === 'timeline-mixed' && row.projectId ? state.projects.find((entry) => entry.id === row.projectId) ?? null : null),
    [detailed, row.projectId, row.renderContext],
  ));
  const projectNamed = useZoneProjectNames();
  const branch = resolveTooltipBranchLabel(row.secondaryMeta, node.worktree?.branch ?? null);
  const { refLines } = useSessionRefLines(session, node.worktree, false);
  const primaryRef = refLines[0] ?? null;
  const moreRefCount = Math.max(0, refLines.length - 1);
  const refMark = (withLabel: boolean) => (primaryRef ? (
    <span
      role="img"
      aria-label={refLines.map((line) => line.text).join(', ')}
      className="inline-flex shrink-0 items-center gap-0.5 typography-micro text-muted-foreground"
    >
      <Icon name={primaryRef.icon} className={cn('size-3', primaryRef.color && 'oc-ref-tint')} style={primaryRef.color ? refTintStyle(primaryRef.color) : undefined} />
      {withLabel ? <span className="leading-none tabular-nums">{primaryRef.label}</span> : null}
      {withLabel && moreRefCount > 0 ? <span className="leading-none tabular-nums text-muted-foreground">+{moreRefCount}</span> : null}
    </span>
  ) : null);
  const inSpace = row.secondaryMeta?.inSpace === true;
  const projectRoot = useProjectsStore(React.useCallback(
    (state) => (row.projectId ? state.projects.find((entry) => entry.id === row.projectId)?.path ?? null : null),
    [row.projectId],
  ));
  const guestMarks = useSessionRowGuestMarks({
    shown: true,
    sessionId: session.sessionId,
    directory: getSessionDirectory(session) ?? null,
    projectId: row.projectId ?? null,
    projectRoot,
    worktree: node.worktree,
    inProjectTree: row.renderContext === 'project' && !row.archived,
    metaBranch: inSpace ? null : row.secondaryMeta?.branchLabel ?? null,
  });
  const marks = <MobileGuestMarks marks={guestMarks} onOpenRow={() => selectMobileSession(session, row.projectId, actions.close)} />;
  const toggle = hasChildren
    ? () => toggleParent(sessionExpansionKey(row.renderContext, row.archived, session.sessionId))
    : undefined;

  const setRevealed = (next: boolean) => useMobileSidebarRowsStore.getState().setRevealed(row.key, next);
  const select = () => {
    if (revealed) {
      setRevealed(false);
      return;
    }
    selectMobileSession(session, row.projectId, actions.close);
  };
  const stopRename = () => useMobileSidebarRowsStore.getState().stopRename();
  const guestActions = guestSessionActions(useGuestActions([directory, projectRoot]));
  const loadRecords = useSessionMessageRecordsForExport();
  const runGuestAction = (entry: GuestActionEntry) => {
    void runGuestSessionAction({
      entry,
      t,
      session: { id: session.sessionId, title: session.title, directory },
      loadRecords: () => (directory
        ? loadRecords({ directory, sessionId: session.sessionId }).catch(() => null)
        : Promise.resolve(null)),
      onLoadFailed: () => toast.error(t('sessions.sidebar.session.export.failedLoadHistory')),
    });
  };
  const waitingOnUser = pendingRequests.hasPermission || pendingRequests.hasForm;
  const openPendingRequest = (kind: BlockingRequestKind) => {
    if (revealed) {
      setRevealed(false);
      return;
    }
    const target = findBlockingRequestTarget(
      selectBlockingBadgeSessions(node, expanded, badgeDirectory, showSubagentSessions),
      kind,
    );
    if (!target) return;
    openBlockingRequestTarget(target, (sessionId, targetDirectory) => {
      useUIStore.getState().closeMainSurfaces();
      if (row.projectId) useProjectsStore.getState().setActiveProjectIdOnly(row.projectId);
      void useSessionUIStore.getState().setCurrentSession(sessionId, targetDirectory);
      actions.close();
    });
  };
  const pendingBadgeButtons = waitingOnUser && !renaming
    ? <MobileSessionPendingBadgeButtons {...pendingRequests} onOpen={openPendingRequest} />
    : null;
  const liveState = aiRename.pending
    ? <Icon name="loader-4" className="size-3 shrink-0 animate-spin text-status-info" aria-label={t('sessions.aiRename.generating')} />
    : (isStreaming || showUnread) && !waitingOnUser ? <SessionActivityIndicator state={turnActivity ?? 'unread'} /> : null;
  const timeSlot = showActivityDuration && !waitingOnUser
    ? <SessionActivityDuration sessionId={session.sessionId} running={isStreaming} className="shrink-0 typography-micro" />
    : null;
  const pinMarker = pinned && !inPinnedZone
    ? <Icon name="pushpin" className="size-3 shrink-0 text-muted-foreground" aria-label={t('sessions.sidebar.session.status.pinned')} />
    : null;
  const doneHint = showDoneHint
    ? <Icon name="check" className="size-3.5 shrink-0 text-muted-foreground" aria-label={t('sessions.sidebar.session.work.doneSuggested')} />
    : null;
  const titleText = (
    <span dir="auto" className={cn('block min-w-0 flex-1 truncate oc-ui-start-align typography-ui-label', mobileSessionTitleClass({ active: highlighted, repeat: row.repeat, unread: showUnread, running: isStreaming, pending: pendingRequests }))}>
      {title}
    </span>
  );
  const renameForm = (indent: number, className?: string) => (
    <MobileSessionRenameForm
      initialTitle={title}
      indent={indent}
      aiRename={aiRename}
      className={className}
      onSubmit={(next) => {
        stopRename();
        void renameMobileSession(session.sessionId, next, t);
      }}
      onCancel={stopRename}
    />
  );

  let content: React.ReactNode;
  if (detailed) {
    const lead = project ? <>
      <MobileProjectIcon project={project} size="xs" />
      {projectNamed ? <TimelineProjectName project={project} separated={false} /> : null}
    </> : null;
    const hasSecondLine = Boolean(project || branch || getSessionGoal(session) || primaryRef || waitingOnUser);
    content = (
      <MobileTwoLineLayout
        indent={geometry.detailedLeft(depth)}
        onSelect={renaming ? undefined : select}
        chevron={toggle ? <MobileRowChevron expanded={expanded} label={title} kind="session" onToggle={toggle} /> : null}
        firstLine={renaming
          ? renameForm(0, 'h-[1lh] pe-0 typography-ui-label [&_button]:size-6 [&_button>svg]:size-3.5')
          : <>
            {titleText}
            {doneHint}
            {hasSecondLine ? null : marks}
            {pinMarker}
            {liveState}
            {timeSlot}
          </>}
        secondLine={hasSecondLine ? <>
          {lead}
          {branch ? <>
            {inSpace
              ? <Icon name="instance" className="size-3.5 shrink-0" aria-hidden={false} role="img" aria-label={t('sessions.sidebar.group.space')} />
              : <Icon name="git-branch" className="size-3.5 shrink-0" />}
            <span className="block min-w-0 truncate typography-micro">{branch}</span>
          </> : null}
          <span className="ms-auto flex shrink-0 items-center gap-1.5">
            <MobileSessionGoalGlyph session={session} />
            {refMark(true)}
            {marks}
            {pendingBadgeButtons
              ? <span aria-hidden="true" className="invisible flex shrink-0 items-center gap-1.5"><MobileSessionPendingBadges {...pendingRequests} /></span>
              : <MobileSessionPendingBadges {...pendingRequests} />}
          </span>
        </> : null}
        secondLineEnd={pendingBadgeButtons}
      />
    );
  } else {
    content = <>
      {toggle ? (
        <MobileSlotChevron slotLeft={geometry.slotLeft(depth)}>
          <MobileRowChevron expanded={expanded} label={title} kind="session" onToggle={toggle} />
        </MobileSlotChevron>
      ) : null}
      {renaming ? renameForm(geometry.textLeft(depth)) : (
        <button
          type="button"
          className={cn('flex h-9 min-w-0 flex-1 items-center gap-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', pendingBadgeButtons ? 'pe-2.5' : 'pe-3.5')}
          style={{ paddingInlineStart: geometry.textLeft(depth), touchAction: 'manipulation' }}
          onClick={select}
        >
          {titleText}
          {doneHint}
          <MobileSessionGoalGlyph session={session} />
          {refMark(false)}
          {marks}
          {pendingBadgeButtons ? null : <MobileSessionPendingBadges {...pendingRequests} />}
          {pinMarker}
          {liveState}
          {timeSlot}
        </button>
      )}
      {pendingBadgeButtons ? <span className="flex h-9 shrink-0 items-center gap-2.5 pe-3.5">{pendingBadgeButtons}</span> : null}
    </>;
  }

  const menu = (
    <>
      <SessionReadMenuItem sessionId={session.sessionId} Item={ContextMenuItem} showShortcut={false} />
      <ContextMenuItem onClick={() => useMobileSidebarRowsStore.getState().startRename(row.key)}>
        <Icon name="edit" className="me-1 size-4" />
        {t('sessions.sidebar.session.menu.rename')}
      </ContextMenuItem>
      {pin ? (
        <ContextMenuItem onClick={pin.onToggle}>
          <Icon name={pin.pinned ? 'unpin' : 'pushpin'} className="me-1 size-4" />
          {pin.pinned ? t('sessions.sidebar.session.menu.unpin') : t('sessions.sidebar.session.menu.pin')}
        </ContextMenuItem>
      ) : null}
      {work ? (
        <ContextMenuItem onClick={work.onToggle}>
          <Icon name={work.inWork ? 'check' : 'eye'} className="me-1 size-4" />
          {work.inWork ? t('sessions.sidebar.session.work.markDone') : t('sessions.sidebar.session.work.track')}
        </ContextMenuItem>
      ) : pinBlocksWork ? <TrackBlockedByPinItem Item={ContextMenuItem} touch /> : null}
      <ContextMenuItem onClick={() => { void runMobileSubtreeAction('archive', session, t); }}>
        <Icon name="archive" className="me-1 size-4" />
        {t('sessions.sidebar.bulkActions.archive')}
      </ContextMenuItem>
      {guestActions.length > 0 ? <ContextMenuSeparator /> : null}
      {guestActions.map((entry) => (
        <ContextMenuItem key={`${entry.guest.id}:${entry.action.id}`} onClick={() => runGuestAction(entry)}>
          <GuestIcon icon={entry.icon} iconSrc={entry.iconSrc} className="me-1 size-4" />
          {entry.action.label}
        </ContextMenuItem>
      ))}
    </>
  );

  return (
    <MobileRowMenu disabled={renaming || revealed} menu={menu}>
      <MobileSwipeActionsRow
        actionsWidth={ROW_ACTIONS_WIDTH + (work ? ROW_ACTION_SLOT_WIDTH : 0) + (pin ? ROW_ACTION_SLOT_WIDTH : 0)}
        revealed={revealed}
        onRevealedChange={setRevealed}
        dataActiveSession={highlighted}
        sessionId={session.sessionId}
        contentClassName={cn('relative flex w-full items-center bg-background transition-colors', active && !row.repeat && MOBILE_ACTIVE_ROW_CLASS)}
        actions={(
          <MobileSessionRowActions
            sessionId={session.sessionId}
            title={title}
            revealed={revealed}
            confirmingDelete={armed}
            onArchive={() => { setRevealed(false); void runMobileSubtreeAction('archive', session, t); }}
            onRequestDelete={() => useMobileSidebarRowsStore.getState().arm(row.key)}
            onConfirmDelete={() => { setRevealed(false); void runMobileSubtreeAction('delete', session, t); }}
            onRequestRename={() => useMobileSidebarRowsStore.getState().startRename(row.key)}
            onRevealedChange={setRevealed}
            work={work}
            pin={pin}
          />
        )}
      >
        {content}
      </MobileSwipeActionsRow>
    </MobileRowMenu>
  );
};
