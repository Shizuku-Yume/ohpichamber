import { describe, expect, test } from 'bun:test';
import { PartSchema } from '@ohpichamber/agent-contract';
import { readContextPart } from '@/lib/messages/contextParts';


describe('a sent message context chip parsed through the canonical contract', () => {
    test('a file-quote metadata part survives the strict canonical parse as a readable context part', () => {
        const part = PartSchema.parse(JSON.parse(JSON.stringify({
            type: 'text', partId: 'prompt:context:0', content: 'context body',
            metadata: { ohpichamberContext: { kind: 'file-quote', fileLabel: 'src/app.ts', startLine: 40, endLine: 42, quote: 'const a = 1', text: 'explain this' } },
        })));
        expect(readContextPart(part)).toMatchObject({ kind: 'file-quote', fileLabel: 'src/app.ts', startLine: 40, endLine: 42, quote: 'const a = 1', text: 'explain this' });
    });

    test('a code-comment part carrying its diff origin survives the strict parse with the origin intact', () => {
        const origin = { kind: 'branch' as const, directory: '/repo', headRef: 'refs/heads/feature', baseRef: 'refs/heads/main' };
        const part = PartSchema.parse(JSON.parse(JSON.stringify({
            type: 'text', partId: 'prompt:context:0', content: 'comment body',
            metadata: {
                ohpichamberContext: {
                    kind: 'code-comment', source: 'diff', fileLabel: 'src/app.ts', startLine: 40, endLine: 40,
                    language: 'typescript', code: 'export const value40 = 4000;', text: 'This rename deserves a second look.', origin,
                },
            },
        })));
        const payload = readContextPart(part);
        expect(payload).toMatchObject({ kind: 'code-comment', source: 'diff', fileLabel: 'src/app.ts', startLine: 40, origin });
    });
});
