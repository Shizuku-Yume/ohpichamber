import { addLinkedIssues } from '@/sync/session-metadata-actions';
import { toLinkedIssue, type ComposerReference } from '../../composer/composerReferences';

export const recordLinkedReferences = (
    sessionId: string,
    directory: Parameters<typeof addLinkedIssues>[1],
    references: readonly ComposerReference[],
) => {
    const linkedAt = Date.now();
    const linked = references.flatMap((reference) => toLinkedIssue(reference, linkedAt) ?? []);
    if (linked.length === 0) return;
    void addLinkedIssues(sessionId, directory, linked).catch(() => undefined);
};
