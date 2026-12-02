import type { Message, Session, Subagent } from '@ohpichamber/agent-contract';
import { sumMessagesCost, type SessionCostTree } from '@/components/chat/work-status/subagentCost';

export type SessionSliceEntry = readonly [string, readonly Session[]];
export type MessageSliceEntry = readonly [string, Record<string, Message[] | undefined>];

type SliceMembership = {
  slice: readonly Session[];
  positionById: ReadonlyMap<string, number>;
  childIdsByParent: ReadonlyMap<string, readonly string[]>;
};

const membershipByDirectory = new Map<string, SliceMembership>();
let membershipBuilds = 0;

export const countSessionCostMembershipBuilds = (): number => membershipBuilds;

const sameMembership = (previous: readonly Session[], next: readonly Session[]): boolean => {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    const before = previous[index];
    const after = next[index];
    if (before === after) continue;
    if (
      before.sessionId !== after.sessionId
      || before.parentSessionId !== after.parentSessionId
      || (before.archivedAt !== undefined) !== (after.archivedAt !== undefined)
    ) return false;
  }
  return true;
};

const buildMembership = (slice: readonly Session[]): SliceMembership => {
  membershipBuilds += 1;
  const positionById = new Map<string, number>();
  const childIdsByParent = new Map<string, string[]>();
  slice.forEach((session, position) => {
    positionById.set(session.sessionId, position);
    if (!session.parentSessionId || session.archivedAt !== undefined) return;
    const siblings = childIdsByParent.get(session.parentSessionId);
    if (siblings) siblings.push(session.sessionId);
    else childIdsByParent.set(session.parentSessionId, [session.sessionId]);
  });
  return { slice, positionById, childIdsByParent };
};

const readMembership = (directory: string, slice: readonly Session[]): SliceMembership => {
  const cached = membershipByDirectory.get(directory);
  if (cached?.slice === slice) return cached;
  const next = cached && sameMembership(cached.slice, slice)
    ? { ...cached, slice }
    : buildMembership(slice);
  membershipByDirectory.set(directory, next);
  return next;
};

type SessionCostTreeInput = {
  activeChildrenByParentId: ReadonlyMap<string, readonly string[]>;
  isListed: (sessionId: string) => boolean;
  sessionSlices: Iterable<SessionSliceEntry>;
  messageSlices: Iterable<MessageSliceEntry>;
  byParent: Readonly<Record<string, readonly Subagent[] | undefined>>;
  overrideMessages?: ReadonlyMap<string, readonly Message[] | undefined>;
  overrideSubagents?: ReadonlyMap<string, readonly Subagent[] | undefined>;
};

export const readSessionCostTree = ({
  activeChildrenByParentId,
  isListed,
  sessionSlices,
  messageSlices,
  byParent,
  overrideMessages,
  overrideSubagents,
}: SessionCostTreeInput): SessionCostTree => {
  const memberships: SliceMembership[] = [];
  for (const [directory, slice] of sessionSlices) {
    memberships.push(readMembership(directory, slice));
  }
  const messageMaps: Array<Record<string, Message[] | undefined>> = [];
  for (const [, messages] of messageSlices) {
    messageMaps.push(messages);
  }

  return {
    readSessionCost: (sessionId) => {
      if (overrideMessages?.has(sessionId)) {
        return sumMessagesCost(overrideMessages.get(sessionId));
      }
      for (const map of messageMaps) {
        const list = map[sessionId];
        if (list !== undefined) return sumMessagesCost(list);
      }
      return undefined;
    },
    childIdsOf: (sessionId) => {
      const listed = activeChildrenByParentId.get(sessionId);
      let unlisted: string[] | undefined;
      for (const membership of memberships) {
        for (const childId of membership.childIdsByParent.get(sessionId) ?? []) {
          if (isListed(childId) || listed?.includes(childId) || unlisted?.includes(childId)) continue;
          (unlisted ??= []).push(childId);
        }
      }
      if (!unlisted) return listed;
      return listed ? [...listed, ...unlisted] : unlisted;
    },
    subagentsOf: (sessionId) => (
      overrideSubagents?.has(sessionId)
        ? overrideSubagents.get(sessionId)
        : byParent[sessionId]
    ),
  };
};
