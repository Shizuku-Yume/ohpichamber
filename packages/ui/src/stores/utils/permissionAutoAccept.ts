import { z } from "zod";
import type { Session } from '@ohpichamber/agent-contract';

// A wire `'safety'` mode predates its removal: it asked the classifier to
// screen permissions. With the classifier gone it behaves as `'ask'`.
const permissionModeSchema = z.enum(["ask", "safety", "auto"]).transform((mode) => (mode === "safety" ? "ask" : mode));

export type PermissionMode = "ask" | "auto";

export type PermissionModeMap = Record<string, PermissionMode>;

export const nextPermissionMode = (mode: PermissionMode): PermissionMode => (mode === "ask" ? "auto" : "ask");


export type PermissionPolicySnapshot = {
  modes: PermissionModeMap;
  revision?: number;
};

export const permissionPolicyWireSchema = z.object({
  sessions: z.record(z.string().min(1), z.boolean()),
  modes: z.record(z.string().min(1), permissionModeSchema).optional(),
  revision: z.number().int().nonnegative().optional(),
});

type PermissionPolicyWire = z.infer<typeof permissionPolicyWireSchema>;

export const policySnapshotFromWire = (wire: PermissionPolicyWire): PermissionPolicySnapshot => ({
  modes: wire.modes ?? Object.fromEntries(
    Object.entries(wire.sessions).map(([sessionId, enabled]) => [sessionId, enabled ? "auto" : "ask"] as const),
  ),
  revision: wire.revision,
});

const buildSessionMap = (sessions: readonly Session[]): Map<string, Session> => {
  const map = new Map<string, Session>();
  for (const session of sessions) {
    map.set(session.sessionId, session);
  }
  return map;
};

const resolveLineage = (
  sessionId: string,
  sessions: readonly Session[],
  sessionById?: ReadonlyMap<string, Session>,
): string[] => {
  const map = sessionById ?? buildSessionMap(sessions);
  const result: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = sessionId;

  while (current && !seen.has(current)) {
    seen.add(current);
    result.push(current);
    current = map.get(current)?.parentSessionId;
  }

  return result;
};

export const resolvePermissionMode = (input: {
  modes: PermissionModeMap;
  sessions: readonly Session[];
  sessionById?: ReadonlyMap<string, Session>;
  sessionId: string;
}): PermissionMode | null => {
  const { modes, sessions, sessionById, sessionId } = input;
  if (Object.keys(modes).length === 0) return null;

  for (const id of resolveLineage(sessionId, sessions, sessionById)) {
    const mode = modes[id];
    if (mode) return mode;
  }

  return null;
};
