import { describe, expect, test } from 'bun:test';
import type { Message, Part } from '@ohpichamber/agent-contract';
import { selectUnansweredPrompt } from './unanswered-prompt';

let ids = 0;
const nextId = () => `id_${++ids}`;

const makeMessage = (role: Message['role'], parts: Part[]): Message => ({
    messageId: nextId(),
    sessionId: 'ses_1',
    turnId: 'turn_1',
    role,
    createdAt: 1,
    parts,
});

const textPart = (content: string): Part => ({ type: 'text', partId: nextId(), content });
const reasoningPart = (content: string): Part => ({ type: 'reasoning', partId: nextId(), content });
const toolCallPart = (): Part => ({
    type: 'tool_call', partId: nextId(), toolCallId: nextId(), toolName: 'read', input: {}, status: 'running',
});

const user = (text: string) => makeMessage('user', [textPart(text)]);
const assistant = (parts: Part[]) => makeMessage('assistant', parts);
const system = () => makeMessage('system', [textPart('compaction')]);

describe('selectUnansweredPrompt', () => {
    test('the latest prompt is unanswered while the model only thinks or has written nothing visible yet', () => {
        expect(selectUnansweredPrompt([user('fix the typo')])?.parts[0]).toMatchObject({ type: 'text' });
        const reasoningOnly = selectUnansweredPrompt([user('hi'), assistant([reasoningPart('thinking'), textPart('  ')])]);
        expect(reasoningOnly?.role).toBe('user');
    });

    test('any answer text or a tool call means the prompt was answered', () => {
        expect(selectUnansweredPrompt([user('hi'), assistant([textPart('Hello')])])).toBeNull();
        expect(selectUnansweredPrompt([user('hi'), assistant([toolCallPart()])])).toBeNull();
        expect(selectUnansweredPrompt([user('hi'), assistant([reasoningPart('thinking'), textPart('answer')])])).toBeNull();
    });

    test('intervening system work after the prompt means it is no longer a bare unanswered prompt', () => {
        expect(selectUnansweredPrompt([user('hi'), system()])).toBeNull();
    });

    test('an earlier answered turn does not matter when the latest prompt is unanswered', () => {
        const result = selectUnansweredPrompt([
            user('first'),
            assistant([textPart('done')]),
            user('second'),
        ]);
        expect(result?.parts[0]).toMatchObject({ type: 'text', content: 'second' });
    });

    test('a transcript ending in an assistant message with real content has no unanswered prompt', () => {
        expect(selectUnansweredPrompt([])).toBeNull();
        expect(selectUnansweredPrompt([assistant([textPart('hi')])])).toBeNull();
    });
});
