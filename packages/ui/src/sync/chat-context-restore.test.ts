import { beforeEach, expect, test } from "bun:test"
import type { Part } from "@openchamber/agent-contract"
import { useInlineCommentDraftStore } from "@/stores/useInlineCommentDraftStore"
import { useLinkedReferenceDrafts } from "@/components/chat/composer/linkedReferenceDrafts"
import { useInputStore } from "./input-store"
import { applyRestoredChips, chipsFromMessageParts } from "./chat-context-restore"

const directory = "/repo"
const sessionId = "session-a"
const target = { directory, sessionKey: sessionId }
const identity = { runtimeKey: "test", directory, sessionId }

const commentPart: Part = {
    type: "text", partId: "msg:context:0", content: "comment model text",
    metadata: {
        openchamberContext: {
            kind: "code-comment", source: "diff", fileLabel: "src/app.ts", startLine: 40, endLine: 40,
            language: "typescript", code: "export const value40 = 4000;", text: "Worth a second look.",
            origin: { kind: "branch", baseRef: "refs/heads/main", headRef: "feature", directory },
        },
    },
}

beforeEach(() => {
    useInlineCommentDraftStore.setState({ drafts: {} })
    useLinkedReferenceDrafts.setState({ drafts: new Map() })
    useInputStore.setState({ pendingSyntheticParts: null, pinnedSyntheticParts: new Map() })
})

test("a code-comment metadata part restores as a diff draft with its origin", () => {
    const chips = chipsFromMessageParts([commentPart])
    expect(chips.drafts).toHaveLength(1)
    expect(chips.drafts[0]).toMatchObject({ source: "diff", fileLabel: "src/app.ts", startLine: 40, text: "Worth a second look." })
    applyRestoredChips(chips, target, identity)
    const drafts = useInlineCommentDraftStore.getState().getDrafts(target)
    expect(drafts).toHaveLength(1)
    expect(drafts[0]).toMatchObject({ fileLabel: "src/app.ts", startLine: 40 })
})

test("restoring the same chips twice never duplicates drafts or synthetic parts", () => {
    const syntheticPart: Part = {
        type: "text", partId: "msg:context:1", content: "model-only context",
        metadata: { openchamberContext: { kind: "unknown-future-kind" } },
    }
    const chips = chipsFromMessageParts([commentPart, syntheticPart])
    expect(chips.synthetic).toHaveLength(1)
    applyRestoredChips(chips, target, identity)
    applyRestoredChips(chips, target, identity)
    expect(useInlineCommentDraftStore.getState().getDrafts(target)).toHaveLength(1)
    expect(useInputStore.getState().getPendingSyntheticParts(null)).toHaveLength(1)
    expect(useInputStore.getState().getPendingSyntheticParts(sessionId)).toHaveLength(1)
})

test("restored synthetic context lands in both the main and the session-scoped composer slots", () => {
    const syntheticPart: Part = {
        type: "text", partId: "msg:context:2", content: "model-only context",
        metadata: { openchamberContext: { kind: "unknown-future-kind" } },
    }
    const chips = chipsFromMessageParts([syntheticPart])
    expect(chips.synthetic).toHaveLength(1)
    applyRestoredChips(chips, target, identity)
    const sessionScoped = useInputStore.getState().getPendingSyntheticParts(sessionId)
    expect(sessionScoped).toHaveLength(1)
    expect(sessionScoped?.[0]?.text).toBe("model-only context")
    expect(useInputStore.getState().getPendingSyntheticParts(null)).toHaveLength(1)
    // A different session's pinned slot never receives the restored context.
    expect(useInputStore.getState().getPendingSyntheticParts("session-b")).toBeNull()
})

test("unknown payloads restore as model-only synthetic context, not as chips", () => {
    const part: Part = { type: "text", partId: "p", content: "plain context without metadata" }
    const chips = chipsFromMessageParts([part])
    expect(chips.drafts).toHaveLength(0)
    expect(chips.references).toHaveLength(0)
    expect(chips.synthetic).toHaveLength(0)
})
