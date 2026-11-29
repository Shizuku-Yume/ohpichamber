import { describe, expect, test } from 'bun:test';

import type { Part, ToolCallPart } from '@openchamber/agent-contract';
import { countActivityGroup, segmentActivity } from './activityGroups';
import type { ChatMessageEntry } from './types';

let next = 0;

const tool = (toolName: string, status: 'completed' | 'failed' | 'running' = 'completed'): ToolCallPart => {
    const partId = `${toolName}-${next++}`;
    return { type: 'tool_call', partId, toolCallId: partId, toolName, input: {}, status };
};

const failedResult = (toolCallId: string, toolName: string): Part => ({
    type: 'tool_result', partId: `${toolCallId}-result`, toolCallId, toolName, isError: true, error: 'Timed out',
});

const text = (content: string): Part => ({ type: 'text', partId: `text-${next++}`, content });

const thought = (): Part => ({ type: 'reasoning', partId: `thought-${next++}`, content: 'Thinking' });

const reads = (count: number) => Array.from({ length: count }, () => tool('read'));

const step = (parts: Part[]): ChatMessageEntry => ({
    messageId: `m-${next++}`, sessionId: 's', turnId: 't', role: 'assistant', createdAt: 1, parts,
});

const lines = (parts: Part[], live = false) => segmentActivity(parts.map((part) => step([part])), false, live)
    .map((segment) => `${segment.phase ?? 'alone'}:${segment.parts.length}`);

describe('segmentActivity', () => {
    test('a long turn reads as its phases, across steps', () => {
        expect(lines([...reads(12), tool('bash'), tool('edit'), tool('edit'), tool('bash'), tool('bash')]))
            .toEqual(['explore:12', 'run:1', 'edit:2', 'run:2']);
    });

    test('a few look-ups between edits belong to the edits, many are a phase of their own', () => {
        expect(lines([tool('edit'), ...reads(4), tool('edit')])).toEqual(['edit:6']);
        expect(lines([tool('edit'), ...reads(6), tool('edit')])).toEqual(['edit:1', 'explore:6', 'edit:1']);
    });

    test('look-ups after the last work join it once the turn ends', () => {
        const parts = [tool('edit'), tool('bash'), ...reads(2)];
        expect(lines(parts, true)).toEqual(['edit:1', 'run:1', 'explore:2']);
        expect(lines(parts)).toEqual(['edit:1', 'run:3']);
    });

    test('text, subagents and questions stand alone and split the work around them', () => {
        expect(lines([...reads(2), text('Found it'), ...reads(2), tool('task'), tool('ask'), ...reads(2)]))
            .toEqual(['explore:2', 'alone:1', 'explore:2', 'alone:1', 'alone:1', 'explore:2']);
    });

    test('a tool result follows its call inside the group instead of breaking it', () => {
        const call = tool('bash');
        const result: Part = {
            type: 'tool_result', partId: `${call.partId}-result`, toolCallId: call.toolCallId, toolName: 'bash', isError: false, output: 'ok',
        };
        expect(lines([call, result, tool('bash')])).toEqual(['run:3']);
    });

    test('a call of no phase goes with the work around it', () => {
        expect(lines([tool('eval'), ...reads(3), tool('todo'), ...reads(3)])).toEqual(['explore:8']);
    });

    test('counts calls by what they did; a failed call or result counts once', () => {
        const failedCall = tool('bash', 'failed');
        const counts = countActivityGroup([
            ...reads(2), tool('grep'), tool('bash'), failedCall, failedResult(failedCall.toolCallId, 'bash'), tool('todo'), tool('todo'),
        ]);
        expect(counts).toEqual({ reads: 2, searches: 1, skills: 0, web: 0, commands: 2, other: new Map([['todo', 2]]), failed: 1 });
    });

    test('a thought joins the work before it as soon as it appears, and stays there', () => {
        const parts = [thought(), tool('bash'), tool('bash'), thought()];
        const phases = (all: Part[]) => segmentActivity(all.map((part) => step([part])), true, true).map((segment) => `${segment.phase ?? 'alone'}:${segment.parts.length}`);
        expect(phases(parts)).toEqual(['run:4']);
        expect(phases([...parts, tool('bash')])).toEqual(['run:5']);
        expect(phases([...parts, text('Done')])).toEqual(['run:4', 'alone:1']);
    });

    test('the group at the end of a running turn has its header from the first call', () => {
        const grouped = (parts: Part[], live: boolean) => segmentActivity(parts.map((part) => step([part])), false, live).map((segment) => segment.grouped);
        expect(grouped([tool('bash')], true)).toEqual([true]);
        expect(grouped([tool('bash')], false)).toEqual([false]);
        expect(grouped([tool('bash'), text('Done')], true)).toEqual([false, false]);
        expect(grouped([tool('task')], true)).toEqual([false]);
    });

    test('a segment key and message ids come from the canonical parts', () => {
        const first = tool('read');
        const segments = segmentActivity([step([first, tool('read')])], false, false);
        expect(segments).toHaveLength(1);
        expect(segments[0]?.key).toBe(`group:${first.partId}`);
        expect(segments[0]?.messageIds).toHaveLength(1);
    });
});
