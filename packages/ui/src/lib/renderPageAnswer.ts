import type { JsonValue } from '@ohpichamber/agent-contract';
import { readHostError } from './hostProblem';
import { runtimeFetch } from './runtime-fetch';

export async function answerRenderedPage(input: {
    sessionId: string;
    callId: string;
} & ({ summary: string; data: JsonValue } | { notDrawn: string[] } | { declined: true })): Promise<void> {
    const response = await runtimeFetch('/api/ohpichamber/render/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
    });
    if (response.ok) return;
    throw await readHostError(response);
}
