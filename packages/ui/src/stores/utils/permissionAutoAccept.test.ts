import { describe, expect, test } from "bun:test"
import type { Session } from '@ohpichamber/agent-contract'
import {
  nextPermissionMode,
  permissionPolicyWireSchema,
  policySnapshotFromWire,
  resolvePermissionMode,
  type PermissionModeMap,
} from "./permissionAutoAccept"

function makeSession(sessionId: string, parentSessionId?: string): Session {
  return {
    sessionId,
    projectId: "project_1",
    workspaceId: "workspace_1",
    displayPath: ".",
    ...(parentSessionId ? { parentSessionId } : {}),
    rootSessionId: parentSessionId ?? sessionId,
    createdAt: 1,
    updatedAt: 1,
    epoch: "epoch_1",
    headSequence: "0",
    runtimeStatus: "idle",
    activeRunId: null,
    mode: { kind: "main" },
    metadata: null,
    metadataRevision: "0",
    archiveRevision: "0",
  }
}

describe("resolvePermissionMode", () => {
  test("is null when the policy has not been read, never ask", () => {
    expect(resolvePermissionMode({
      modes: {},
      sessions: [makeSession("s1")],
      sessionId: "s1",
    })).toBeNull()
  })

  test("is null when the read policy holds no entry for this lineage", () => {
    expect(resolvePermissionMode({
      modes: { s2: "auto" },
      sessions: [makeSession("s1")],
      sessionId: "s1",
    })).toBeNull()
  })

  test("returns the session's own mode", () => {
    const modes: PermissionModeMap = { s1: "auto" }
    expect(resolvePermissionMode({
      modes,
      sessions: [makeSession("s1")],
      sessionId: "s1",
    })).toBe("auto")
  })

  test("inherits from the nearest ancestor", () => {
    const modes: PermissionModeMap = { grandparent: "auto" }
    const sessions = [
      makeSession("grandparent"),
      makeSession("parent", "grandparent"),
      makeSession("child", "parent"),
    ]
    expect(resolvePermissionMode({
      modes,
      sessions,
      sessionId: "child",
    })).toBe("auto")
  })

  test("uses a prebuilt session index for lineage lookup", () => {
    const parent = makeSession("parent")
    const child = makeSession("child", "parent")
    expect(resolvePermissionMode({
      modes: { parent: "auto" },
      sessions: [],
      sessionById: new Map([[parent.sessionId, parent], [child.sessionId, child]]),
      sessionId: "child",
    })).toBe("auto")
  })

  test("ignores a sibling's mode", () => {
    const modes: PermissionModeMap = { sibling: "auto" }
    const sessions = [
      makeSession("parent"),
      makeSession("sibling", "parent"),
      makeSession("child", "parent"),
    ]
    expect(resolvePermissionMode({
      modes,
      sessions,
      sessionId: "child",
    })).toBeNull()
  })

  test("a child's own mode overrides its parent", () => {
    const modes: PermissionModeMap = { parent: "auto", child: "ask" }
    const sessions = [
      makeSession("parent"),
      makeSession("child", "parent"),
    ]
    expect(resolvePermissionMode({
      modes,
      sessions,
      sessionId: "child",
    })).toBe("ask")
  })
})

describe("permission mode cycle", () => {
  test("toggles ask and auto", () => {
    expect(nextPermissionMode("ask")).toBe("auto")
    expect(nextPermissionMode("auto")).toBe("ask")
  })
})

describe("policySnapshotFromWire", () => {
  test("parses a legacy safety mode as ask", () => {
    const wire = permissionPolicyWireSchema.parse({ sessions: {}, modes: { s1: "safety" } })
    expect(policySnapshotFromWire(wire).modes).toEqual({ s1: "ask" })
  })
})

