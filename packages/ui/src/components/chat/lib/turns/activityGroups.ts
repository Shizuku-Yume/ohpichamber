import type { Part, ToolCallPart, ToolResultPart } from '@openchamber/agent-contract';
import {
    isExplorationTool,
    isFileChangeTool,
    isQuestionTool,
    isShellTool,
    isSubagentTool,
    isWebTool,
    normalizeToolName,
    toolBaseName,
} from '@/lib/toolHelpers';
import { filterVisibleParts, isEmptyTextPart } from '../../message/partUtils';
import { isInvisibleText } from '@/lib/invisibleText';
import { toToolView } from '../../message/parts/toolView';
import { isShownInPlace } from '../../message/parts/pageRenderView';
import type { ChatMessageEntry } from './types';

export type ActivityPhase = 'explore' | 'edit' | 'run' | 'other';

export interface ActivitySegment {
    key: string;
    phase: ActivityPhase | null;
    grouped: boolean;
    messageIdByPart: ReadonlyMap<string, string>;
    parts: Part[];
    messageIds: string[];
}

type SegmentedPart = { part: Part; messageId: string };
type Run = { phase: ActivityPhase | null; items: SegmentedPart[] };

const MAX_ABSORBED_LOOKUPS = 5;

const isStandaloneCall = (part: ToolCallPart, result: ToolResultPart | undefined, message: ChatMessageEntry): boolean => {
    if (isSubagentTool(part.toolName) || isQuestionTool(part.toolName)) return true;
    if (isShellTool(part.toolName) && result?.errorKind === 'background-job') return true;
    return isShownInPlace(toToolView(part, result, { sessionID: message.sessionId, messageID: message.messageId }));
};

const phaseOf = (toolName: string | undefined): ActivityPhase => {
    if (isFileChangeTool(toolName)) return 'edit';
    if (isShellTool(toolName)) return 'run';
    if (isExplorationTool(toolName) || isWebTool(toolName)) return 'explore';
    return 'other';
};

export const isActivityRowDrawn = (part: Part): boolean => {
    if (part.type === 'reasoning') return !isInvisibleText(part.content);
    if (part.type === 'tool_call') return part.status !== 'cancelled';
    return false;
};

const callCount = (run: Run): number => run.items.filter(({ part }) => part.type === 'tool_call').length;

const mergeNeighbours = (runs: readonly Run[]): Run[] => {
    const merged: Run[] = [];
    for (const run of runs) {
        const previous = merged.at(-1);
        if (previous && run.phase !== null && previous.phase === run.phase) previous.items.push(...run.items);
        else merged.push({ phase: run.phase, items: [...run.items] });
    }
    return merged;
};

const absorbLookups = (runs: readonly Run[], live: boolean): Run[] => {
    const absorbed: Run[] = [];
    let carried: SegmentedPart[] = [];
    runs.forEach((run, index) => {
        const previous = absorbed.at(-1);
        const next = runs[index + 1];
        const small = run.phase === 'explore' && callCount(run) <= MAX_ABSORBED_LOOKUPS;
        if (small && next?.phase === 'edit') {
            carried = run.items;
            return;
        }
        const stillGrowing = live && index === runs.length - 1;
        if (small && !stillGrowing && (previous?.phase === 'edit' || previous?.phase === 'run')) {
            previous.items.push(...run.items);
            return;
        }
        absorbed.push({ phase: run.phase, items: [...carried, ...run.items] });
        carried = [];
    });
    return absorbed;
};

export const visibleMessageParts = (message: ChatMessageEntry, showReasoning: boolean): Part[] => (
    filterVisibleParts(message.parts, { includeReasoning: showReasoning }).filter((part) => !isEmptyTextPart(part))
);

export const segmentActivity = (messages: readonly ChatMessageEntry[], showReasoning: boolean, live: boolean): ActivitySegment[] => {
    const resultsByCall = new Map<string, ToolResultPart>();
    for (const message of messages) {
        for (const part of message.parts) {
            if (part.type === 'tool_result') resultsByCall.set(part.toolCallId, part);
        }
    }

    const runs: Run[] = [];
    let thoughts: SegmentedPart[] = [];
    const pushAlone = (items: SegmentedPart[]) => {
        for (const item of items) runs.push({ phase: null, items: [item] });
    };
    const releaseThoughts = () => {
        pushAlone(thoughts);
        thoughts = [];
    };
    for (const message of messages) {
        for (const part of visibleMessageParts(message, showReasoning)) {
            const item = { part, messageId: message.messageId };
            if (part.type === 'reasoning') {
                const open = runs.at(-1);
                if (open && open.phase !== null) open.items.push(item);
                else thoughts.push(item);
                continue;
            }
            if (part.type === 'tool_result') {
                const owner = runs.at(-1);
                if (owner && owner.phase !== null) owner.items.push(item);
                else pushAlone([item]);
                continue;
            }
            if (part.type !== 'tool_call' || isStandaloneCall(part, resultsByCall.get(part.toolCallId), message)) {
                releaseThoughts();
                pushAlone([item]);
                continue;
            }
            const phase = phaseOf(part.toolName);
            const previous = runs.at(-1);
            const items = [...thoughts, item];
            thoughts = [];
            if (previous && previous.phase !== null && phase === 'other') previous.items.push(...items);
            else if (previous && previous.phase === 'other') {
                previous.phase = phase;
                previous.items.push(...items);
            } else runs.push({ phase, items });
        }
    }
    releaseThoughts();
    return mergeNeighbours(absorbLookups(mergeNeighbours(runs), live)).map(({ phase, items }, index, all) => ({
        key: `group:${items[0].part.partId}`,
        phase,
        grouped: phase !== null && ((live === true && index === all.length - 1) || items.filter(({ part }) => isActivityRowDrawn(part)).length > 1),
        parts: items.map(({ part }) => part),
        messageIds: [...new Set(items.map(({ messageId }) => messageId))],
        messageIdByPart: new Map(items.map(({ part, messageId }) => [part.partId, messageId] as const)),
    }));
};

export interface ActivityGroupCounts {
    reads: number;
    searches: number;
    skills: number;
    web: number;
    commands: number;
    other: ReadonlyMap<string, number>;
    failed: number;
}

export const countActivityGroup = (parts: readonly Part[]): ActivityGroupCounts => {
    const other = new Map<string, number>();
    const counts: ActivityGroupCounts = { reads: 0, searches: 0, skills: 0, web: 0, commands: 0, other, failed: 0 };
    const failedCalls = new Set<string>();
    const seenCalls = new Set<string>();
    for (const part of parts) {
        if (part.type === 'tool_result') {
            if (part.isError) failedCalls.add(part.toolCallId);
            continue;
        }
        if (part.type !== 'tool_call') continue;
        if (seenCalls.has(part.toolCallId)) continue;
        seenCalls.add(part.toolCallId);
        if (part.status === 'failed' || part.status === 'cancelled') failedCalls.add(part.toolCallId);
        const name = normalizeToolName(part.toolName);
        if (isFileChangeTool(name)) continue;
        if (isShellTool(name)) counts.commands += 1;
        else if (toolBaseName(name) === 'skill') counts.skills += 1;
        else if (isWebTool(name)) counts.web += 1;
        else if (isExplorationTool(name)) counts[name === 'read' ? 'reads' : 'searches'] += 1;
        else {
            const label = toolBaseName(name) || name;
            other.set(label, (other.get(label) ?? 0) + 1);
        }
    }
    counts.failed = [...seenCalls].filter((callId) => failedCalls.has(callId)).length;
    return counts;
};
