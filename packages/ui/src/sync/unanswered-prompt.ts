import type { Message } from '@ohpichamber/agent-contract';

const assistantAnswers = (message: Message): boolean =>
    message.parts.some((part) =>
        part.type === 'tool_call'
        || part.type === 'tool_result'
        || (part.type === 'text' && part.content.trim() !== ''));

export const selectUnansweredPrompt = (messages: readonly Message[]): Message | null => {
    const index = messages.map((message) => message.role).lastIndexOf('user');
    const prompt = messages[index];
    if (!prompt || prompt.role !== 'user') return null;
    const answered = messages.slice(index + 1).some((message) =>
        message.role === 'system' || (message.role === 'assistant' && assistantAnswers(message)));
    return answered ? null : prompt;
};
