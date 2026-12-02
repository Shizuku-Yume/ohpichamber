import React from 'react';

import { DiffCount } from '@/components/ui/diff-count';
import { useI18n, type I18nKey } from '@/lib/i18n';
import type { Part } from '@ohpichamber/agent-contract';
import { isFileChangeTool, isShellTool, toolInputPaths } from '@/lib/toolHelpers';
import { toolPresentation } from '@/lib/toolPresentation';
import { countActivityGroup, type ActivityGroupCounts } from '../lib/turns/activityGroups';
import { summarizeLiveActivity } from '../lib/turns/liveActivitySummary';
import type { ChatMessageEntry, TurnRecord } from '../lib/turns/types';
import { FoldLine } from './FoldLine';

type CountLabel = { count: Exclude<keyof ActivityGroupCounts, 'commands' | 'other' | 'failed'>; one: I18nKey; many: I18nKey };

const COUNT_LABELS: readonly CountLabel[] = [
    { count: 'reads', one: 'chat.activityGroup.read', many: 'chat.activityGroup.reads' },
    { count: 'searches', one: 'chat.activityGroup.search', many: 'chat.activityGroup.searches' },
    { count: 'web', one: 'chat.activityGroup.webCall', many: 'chat.activityGroup.webCalls' },
    { count: 'skills', one: 'chat.activityGroup.skill', many: 'chat.activityGroup.skills' },
];

const GROUP_LOOK = {
    edit: { icon: 'group-edit' },
    run: { icon: 'group-run' },
    explore: { icon: 'group-explore' },
    other: { icon: 'group-other' },
} as const;

const groupKind = (files: number, counts: ActivityGroupCounts): keyof typeof GROUP_LOOK => {
    if (files > 0) return 'edit';
    if (counts.commands > 0) return 'run';
    return counts.reads + counts.searches + counts.skills + counts.web > 0 ? 'explore' : 'other';
};

const pendingFileCount = (parts: readonly Part[], changed: readonly { path: string }[]): number => {
    const targets = new Set<string>();
    for (const part of parts) {
        if (part.type !== 'tool_call' || !isFileChangeTool(part.toolName)) continue;
        if (part.status === 'completed' || part.status === 'failed' || part.status === 'cancelled') continue;
        const paths = toolInputPaths(part);
        if (paths.length === 0) {
            targets.add(part.partId);
            continue;
        }
        for (const path of paths) {
            if (!changed.some((file) => file.path.endsWith(path) || path.endsWith(file.path))) targets.add(path);
        }
    }
    return targets.size;
};

export const ActivityGroupLine: React.FC<{ turn: TurnRecord; parts: readonly Part[]; open: boolean; onToggle: () => void }> = ({ turn, parts, open, onToggle }) => {
    const { t } = useI18n();
    const counts = React.useMemo(() => countActivityGroup(parts), [parts]);
    const summary = React.useMemo(() => {
        const ids = new Set(parts.map((part) => part.partId));
        const commandIds = new Set(parts.flatMap((part) =>
            part.type === 'tool_call' && isShellTool(part.toolName) ? [part.toolCallId] : [],
        ));
        const own = (message: ChatMessageEntry) => {
            const partsOfMessage = message.parts.filter((part) =>
                part.type === 'tool_result' && isShellTool(part.toolName) ? commandIds.has(part.toolCallId) : ids.has(part.partId),
            );
            return partsOfMessage.length > 0 ? [{ ...message, parts: partsOfMessage }] : [];
        };
        return summarizeLiveActivity(turn.assistantMessages.flatMap(own));
    }, [parts, turn.assistantMessages]);
    const labels = COUNT_LABELS.flatMap(({ count, one, many }) => (counts[count] > 0 ? [t(counts[count] === 1 ? one : many, { count: counts[count] })] : []));
    if (summary.commands > 0) {
        labels.unshift(t(summary.commands === 1 ? 'chat.liveActivity.ranCommand' : 'chat.liveActivity.ranCommands', { count: summary.commands }));
    }
    if (counts.other.size > 0) {
        labels.push([...counts.other].map(([tool, count]) => {
            const label = toolPresentation(tool).label;
            return count > 1 ? `${label} ×${count}` : label;
        }).join(', '));
    }
    const files = summary.files + pendingFileCount(parts, summary.changedFiles);
    const kind = groupKind(files, counts);
    return (
        <FoldLine icon={GROUP_LOOK[kind].icon} open={open} onToggle={onToggle}>
            {files > 0 ? (
                <span className="flex shrink-0 items-center gap-1 text-[var(--tools-title)]">
                    {t(files === 1 ? 'chat.liveActivity.changedFile' : 'chat.liveActivity.changedFiles', { count: files })}
                    {summary.hasCompleteDiff && (summary.additions > 0 || summary.deletions > 0) ? <DiffCount added={summary.additions} removed={summary.deletions} /> : null}
                </span>
            ) : null}
            <span className="min-w-0 truncate">
                {files > 0 ? null : <span className="text-[var(--tools-title)]">{labels[0] ?? t('chat.liveActivity.title')}</span>}
                {files > 0 ? labels.map((label) => ` · ${label}`) : labels.slice(1).map((label) => ` · ${label}`)}
            </span>
            {counts.failed > 0 ? (
                <span className="shrink-0 text-[var(--status-error)]">{t('chat.activityGroup.failed', { count: counts.failed })}</span>
            ) : null}
        </FoldLine>
    );
};
