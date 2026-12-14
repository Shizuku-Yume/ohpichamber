import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { referenceNumberLabel } from '@/components/references/referencePickerItems';
import { toast } from '@/components/ui';
import { ButtonTooltip, TooltipLabelWithShortcut } from '@/components/ui/action-toolbar';
import { Button } from '@/components/ui/button';
import { ReferenceMarkdownEditor } from '@/components/references/ReferenceMarkdownEditor';
import { commentDraft, commentDraftScope, forgetCommentDraft, rememberCommentDraft } from '@/components/references/referenceCommentDrafts';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type { RepositoryReference, SourceControlReadContext } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { formatShortcutForDisplay } from '@/lib/shortcuts';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import { reviewLabelsOf } from '@/lib/source-control/reviewLabels';
import type { ChangeRequestVoteLabel, ReviewChangeRequestInput, ReviewVerdict } from '@/lib/source-control/types';
import { newMutationKey } from './mutationKey';
import { SourceBoardVotes } from './SourceBoardVotes';

type Busy = 'comment' | 'thread' | 'vote' | ReviewVerdict | null;

type ReplyProps = {
    reference: RepositoryReference;
    context: SourceControlReadContext;
    onRefresh: () => void;
    voteLabels?: ChangeRequestVoteLabel[];
    onLatestRevision?: boolean;
    latestRevision?: string;
};

export const SourceBoardReply: React.FC<ReplyProps> = (props) => {
    const { context, reference } = props;
    const draftKey = `reply:\u0000${commentDraftScope(getRuntimeKey(), context.directory, context.accountId, reference.url)}`;
    return <ReplyComposer key={draftKey} draftKey={draftKey} {...props} />;
};

const ReplyComposer: React.FC<ReplyProps & { draftKey: string }> = ({
    reference, context, onRefresh, voteLabels, onLatestRevision = true, latestRevision, draftKey,
}) => {
    const { t } = useI18n();
    const { sourceControl } = useRuntimeAPIs();
    const [text, setText] = React.useState(() => commentDraft(draftKey) ?? '');
    const changeText = (value: string) => {
        setText(value);
        if (value) rememberCommentDraft(draftKey, value);
        else forgetCommentDraft(draftKey);
    };
    const clearSubmitted = () => {
        if (commentDraft(draftKey) === text) forgetCommentDraft(draftKey);
        setText('');
    };
    const [busy, setBusy] = React.useState<Busy>(null);
    const [votes, setVotes] = React.useState<Record<string, number>>({});

    const descriptor = useSourceControlProvider(reference.provider);
    const review = reviewLabelsOf(descriptor, { voteLabels });
    const label = referenceNumberLabel(reference, descriptor);
    const project = { owner: reference.sourceRepo.owner, name: reference.sourceRepo.repo };
    const openPull = reference.kind === 'pull' && reference.state === 'open' ? reference : null;
    const canStartThread = reference.kind === 'pull' && descriptor.features.startThread;
    const body = text.trim() ? text : null;
    const shortcut = formatShortcutForDisplay('mod+enter');

    const comment = async () => {
        if (!body || busy) return;
        setBusy('comment');
        try {
            const payload = { ...context, idempotencyKey: newMutationKey(), target: { project, number: reference.number }, body };
            if (reference.kind === 'pull') await sourceControl.changeRequestComment(payload);
            else if (reference.kind === 'discussion') await sourceControl.discussionComment(payload);
            else await sourceControl.issueComment(payload);
            clearSubmitted();
            toast.success(t('sourceBoard.reply.toast.commented', { reference: label }));
            onRefresh();
        } catch (error) {
            toast.error(t('sourceBoard.reply.toast.commentFailed', { reference: label }), { description: error instanceof Error ? error.message : String(error) });
        } finally {
            setBusy(null);
        }
    };

    const startThread = async () => {
        if (!body || busy || !canStartThread) return;
        setBusy('thread');
        try {
            await sourceControl.changeRequestStartThread({ ...context, idempotencyKey: newMutationKey(), target: { project, number: reference.number }, body });
            clearSubmitted();
            toast.success(t('sourceBoard.reply.toast.threadStarted', { reference: label }));
            onRefresh();
        } catch (error) {
            toast.error(t('sourceBoard.reply.toast.commentFailed', { reference: label }), { description: error instanceof Error ? error.message : String(error) });
        } finally {
            setBusy(null);
        }
    };

    const sendVerdict = async (verdict: ReviewVerdict) => {
        const option = review.model === 'verdict' ? review.labels[0].options.find((entry) => entry.verdict === verdict) : null;
        if (!openPull || busy || !option || (option.requiresBody && !body)) return;
        setBusy(verdict);
        try {
            const input: ReviewChangeRequestInput = {
                ...context,
                idempotencyKey: newMutationKey(),
                target: { project, number: openPull.number, headSha: openPull.headSha },
                verdict,
            };
            if (body) input.body = body;
            const receipt = await sourceControl.changeRequestReview(input);
            const doneKey = verdict === 'approve' ? 'sourceBoard.reply.toast.approved' : 'sourceBoard.reply.toast.changesRequested';
            if (body && !receipt.result.commented) {
                toast.warning(t(doneKey, { reference: label }), { description: t('sourceBoard.reply.toast.textNotPosted') });
            } else {
                clearSubmitted();
                toast.success(t(doneKey, { reference: label }));
            }
            onRefresh();
        } catch (error) {
            toast.error(t('sourceBoard.reply.toast.reviewFailed', { reference: label }), { description: error instanceof Error ? error.message : String(error) });
            onRefresh();
        } finally {
            setBusy(null);
        }
    };

    const sendVotes = async () => {
        if (!openPull || busy || review.model !== 'votes' || Object.keys(votes).length === 0) return;
        setBusy('vote');
        try {
            const input: ReviewChangeRequestInput = {
                ...context,
                idempotencyKey: newMutationKey(),
                target: { project, number: openPull.number, headSha: latestRevision ?? openPull.headSha },
                votes,
            };
            if (body) input.body = body;
            const receipt = await sourceControl.changeRequestReview(input);
            setVotes({});
            if (body && !receipt.result.commented) {
                toast.warning(t('sourceBoard.vote.toast.voted', { reference: label }), { description: t('sourceBoard.reply.toast.textNotPosted') });
            } else {
                clearSubmitted();
                toast.success(t('sourceBoard.vote.toast.voted', { reference: label }));
            }
            onRefresh();
        } catch (error) {
            toast.error(t('sourceBoard.vote.toast.failed', { reference: label }), { description: error instanceof Error ? error.message : String(error) });
            onRefresh();
        } finally {
            setBusy(null);
        }
    };

    const busyIcon = (kind: Busy) => (busy === kind ? <Icon name="loader-4" className="size-3.5 animate-spin" /> : null);

    return (
        <section className="flex flex-col gap-2 border-t border-edge pt-4" aria-label={t('sourceBoard.reply.label')}>
            <ReferenceMarkdownEditor
                value={text}
                onChange={changeText}
                onSubmit={() => void comment()}
                placeholder={t('sourceBoard.reply.placeholder')}
                aria-label={t('sourceBoard.reply.label')}
                disabled={busy !== null}
                field
            />
            {openPull && review.model === 'votes' ? (
                onLatestRevision ? (
                    <SourceBoardVotes labels={review.labels} votes={votes} onChange={setVotes} disabled={busy !== null} />
                ) : (
                    <p className="typography-meta text-muted-foreground">{t('sourceBoard.vote.olderRevision')}</p>
                )
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
                {openPull && review.model === 'votes' && onLatestRevision && review.labels.some((entry) => entry.permitted.length > 0) ? (
                    <ButtonTooltip label={t('contextTooltips.tracker.sendVotes')}>
                        <Button size="sm" variant="outline" onClick={() => void sendVotes()} disabled={busy !== null || Object.keys(votes).length === 0}>
                            {busyIcon('vote') ?? <Icon name="check" className="size-3.5" />}
                            {t('sourceBoard.vote.send')}
                        </Button>
                    </ButtonTooltip>
                ) : null}
                {openPull && review.model === 'verdict' ? (
                    <>
                        <ButtonTooltip label={t('sourceBoard.reply.requestChangesHint')}>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void sendVerdict('request-changes')}
                                disabled={busy !== null || !body}
                            >
                                {busyIcon('request-changes') ?? <Icon name="file-edit" className="size-3.5" />}
                                {t('sourceBoard.reply.requestChanges')}
                            </Button>
                        </ButtonTooltip>
                        <ButtonTooltip label={t('contextTooltips.tracker.approve')}>
                            <Button size="sm" variant="outline" onClick={() => void sendVerdict('approve')} disabled={busy !== null}>
                                {busyIcon('approve') ?? <Icon name="check" className="size-3.5" />}
                                {t('sourceBoard.reply.approve')}
                            </Button>
                        </ButtonTooltip>
                    </>
                ) : null}
                {canStartThread ? (
                    <ButtonTooltip label={t('sourceBoard.reply.startThreadHint')}>
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void startThread()}
                            disabled={busy !== null || !body}
                        >
                            {busyIcon('thread') ?? <Icon name="chat-thread" className="size-3.5" />}
                            {t('sourceBoard.reply.startThread')}
                        </Button>
                    </ButtonTooltip>
                ) : null}
                <ButtonTooltip label={<TooltipLabelWithShortcut label={t('sourceBoard.reply.comment')} shortcut={shortcut} />}>
                    <Button
                        size="sm"
                        onClick={() => void comment()}
                        disabled={busy !== null || !body}
                    >
                        {busyIcon('comment') ?? <Icon name="chat-1" className="size-3.5" />}
                        {t('sourceBoard.reply.comment')}
                    </Button>
                </ButtonTooltip>
            </div>
        </section>
    );
};
