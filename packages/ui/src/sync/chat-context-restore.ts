import type { Part } from '@openchamber/agent-contract';
import type { ComposerReference } from '@/components/chat/composer/composerReferences';
import { useLinkedReferenceDrafts } from '@/components/chat/composer/linkedReferenceDrafts';
import type { SessionReference } from '@/components/chat/composer/sessionReferences';
import type { ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { draftFromContextPayload, readContextPart } from '@/lib/messages/contextParts';
import type { InlineCommentDraft, InlineCommentDraftTarget } from '@/stores/useInlineCommentDraftStore';
import { useInlineCommentDraftStore } from '@/stores/useInlineCommentDraftStore';
import { useInputStore, type SyntheticContextPart } from './input-store';

export type RestoredContextChips = {
    drafts: Array<Omit<InlineCommentDraft, 'id' | 'createdAt' | 'sessionKey'>>;
    references: ComposerReference[];
    mentions: SessionReference[];
    synthetic: SyntheticContextPart[];
};

export function chipsFromMessageParts(parts: readonly Part[]): RestoredContextChips {
    const restored: RestoredContextChips = { drafts: [], references: [], mentions: [], synthetic: [] };
    for (const part of parts) {
        if (part.type !== 'text') continue;
        const payload = readContextPart(part);
        if (!payload) {
            if (part.metadata && 'openchamberContext' in part.metadata) restored.synthetic.push({ text: part.content, synthetic: true });
            continue;
        }
        switch (payload.kind) {
            case 'shared-page':
                restored.references.push({
                    kind: 'shared-page',
                    shareKey: payload.receivedId ?? payload.host,
                    receivedId: payload.receivedId,
                    host: payload.host,
                    title: payload.title || null,
                    opened: payload.opened,
                    contextText: part.content,
                });
                break;
            case 'repository-issue': {
                const reference: Extract<ComposerReference, { kind: 'repository-issue' }> = {
                    kind: 'repository-issue',
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.content,
                };
                if (payload.provider) reference.provider = payload.provider;
                restored.references.push(reference);
                break;
            }
            case 'repository-discussion':
                restored.references.push({
                    kind: 'repository-discussion',
                    provider: payload.provider,
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.content,
                });
                break;
            case 'change-request': {
                const reference: Extract<ComposerReference, { kind: 'change-request' }> = {
                    kind: 'change-request',
                    provider: payload.provider ?? 'github',
                    number: payload.number,
                    title: payload.title,
                    url: payload.url,
                    head: '',
                    base: '',
                    includeDiff: false,
                    contextText: part.content,
                };
                if (payload.sourceLinks) reference.sourceLinks = payload.sourceLinks;
                restored.references.push(reference);
                break;
            }
            case 'tracker-item':
                restored.references.push({
                    kind: 'tracker-item',
                    provider: payload.provider,
                    identifier: payload.identifier,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.content,
                });
                break;
            case 'session':
                restored.mentions.push({ kind: 'session', sessionId: payload.sessionId, title: payload.title, contextText: part.content });
                break;
            case 'session-message':
                restored.mentions.push({
                    kind: 'session-message',
                    sessionId: payload.sessionId,
                    messageId: payload.messageId,
                    sessionTitle: payload.sessionTitle,
                    excerpt: payload.excerpt,
                    contextText: part.content,
                });
                break;
            case 'guest-issue':
            case 'guest-pr':
                restored.references.push({
                    kind: 'guest',
                    providerId: payload.providerId,
                    id: payload.id,
                    title: payload.title,
                    url: payload.url,
                    contextText: part.content,
                    thread: payload.kind === 'guest-pr' ? 'pull' : 'issue',
                    data: payload.data,
                });
                break;
            default: {
                const draft = draftFromContextPayload(payload);
                if (draft) restored.drafts.push(draft);
                else restored.synthetic.push({ text: part.content, synthetic: true });
                break;
            }
        }
    }
    return restored;
}

export function applyRestoredChips(
    chips: RestoredContextChips,
    target: InlineCommentDraftTarget,
    draftIdentity: ChatDraftIdentity,
): void {
    if (chips.drafts.length > 0) {
        const store = useInlineCommentDraftStore.getState();
        const existing = store.getDrafts(target);
        for (const draft of chips.drafts) {
            const duplicate = existing.some((item) => (
                item.source === draft.source
                && item.fileLabel === draft.fileLabel
                && item.startLine === draft.startLine
                && item.endLine === draft.endLine
                && item.code === draft.code
                && item.text === draft.text
            ));
            if (!duplicate) store.addDraft(target, draft, { written: true });
        }
    }
    if (chips.references.length > 0) {
        useLinkedReferenceDrafts.getState().set(chips.references, draftIdentity);
    }
    if (chips.synthetic.length > 0) {
        const input = useInputStore.getState();
        const pending = input.getPendingSyntheticParts(null) ?? [];
        const missing = chips.synthetic.filter((part) => !pending.some((item) => item.text === part.text));
        if (missing.length > 0) input.setPendingSyntheticParts([...missing, ...pending], null);
        const pinnedPending = input.getPendingSyntheticParts(draftIdentity.sessionId) ?? [];
        const pinnedMissing = chips.synthetic.filter((part) => !pinnedPending.some((item) => item.text === part.text));
        if (pinnedMissing.length > 0) input.setPendingSyntheticParts([...pinnedMissing, ...pinnedPending], draftIdentity.sessionId);
    }
}
