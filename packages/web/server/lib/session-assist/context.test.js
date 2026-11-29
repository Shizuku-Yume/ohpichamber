import { describe, expect, it } from 'vitest';

import { excerpt, loadAssistContext, loadSettledTurns, newestContentId } from './context.js';
import { buildAssistPrompt } from './prompt.js';

const SESSION_ID = 'ses_1';
const BRANCH = { branchId: 'branch_1', branchVersion: '1', leafMessageId: null };
const user = (id, text, turnId = `turn-${id}`) => ({
  messageId: id, sessionId: SESSION_ID, turnId, role: 'user', createdAt: 1,
  parts: [{ type: 'text', partId: `part-${id}`, content: text }],
});
const assistant = (id, text, turnId) => ({
  messageId: id, sessionId: SESSION_ID, turnId, role: 'assistant', createdAt: 2,
  providerId: 'provider-1', modelId: 'model-1',
  parts: [{ type: 'text', partId: `part-${id}`, content: text }],
});
const system = (id, text, turnId) => ({
  messageId: id, sessionId: SESSION_ID, turnId, role: 'system', createdAt: 2,
  parts: [{ type: 'text', partId: `part-${id}`, content: text }],
});
const pair = (id, text = `answer ${id}`) => {
  const turnId = `turn-${id}`;
  return [user(`u${id}`, `request ${id}`, turnId), assistant(`a${id}`, text, turnId)];
};
const page = (messages, nextCursor = null, completedTurnIds = new Set(messages.filter((message) => message.role === 'assistant').map((message) => message.turnId))) => {
  const turnIds = [...new Set(messages.map((message) => message.turnId))];
  const turns = turnIds.map((turnId) => {
    const turnMessages = messages.filter((message) => message.turnId === turnId);
    const userMessage = turnMessages.find((message) => message.role === 'user');
    return {
      turnId, sessionId: SESSION_ID, runId: `run-${turnId}`, status: completedTurnIds.has(turnId) ? 'completed' : 'running',
      userMessageId: userMessage?.messageId || `user-${turnId}`,
      assistantMessageIds: turnMessages.filter((message) => message.role === 'assistant').map((message) => message.messageId),
      startedAt: 1, ...(completedTurnIds.has(turnId) ? { finishedAt: 3 } : {}),
    };
  });
  return { sessionId: SESSION_ID, branch: { ...BRANCH, leafMessageId: messages.at(-1)?.messageId || null }, turns, messages, nextCursor };
};
const load = (readPage) => loadAssistContext({ readPage, signal: new AbortController().signal });

describe('session assist canonical context', () => {
  it('stops at three completed turns and excludes tool and system content', async () => {
    const records = [...pair(1), ...pair(2), ...pair(3), ...pair(4)];
    records.at(-1).parts.push({ type: 'tool_call', partId: 'tool-4', toolCallId: 'call-4', toolName: 'bash', input: {} });
    records.splice(4, 0, system('system-2', 'internal context', 'turn-2'));
    const context = await load(async ({ limit }) => {
      expect(limit).toBe(50);
      return page(records);
    });
    expect(context.turns.map((turn) => turn.user.id)).toEqual(['u2', 'u3', 'u4']);
    expect(context.last.text).toBe('answer 4');
    expect(JSON.stringify(context)).not.toContain('internal context');
  });

  it('assembles older canonical pages before the current page', async () => {
    const older = [...pair(1), ...pair(2)];
    const current = [...pair(3), ...pair(4)];
    const context = await load(async ({ cursor }) => cursor ? page(older) : page(current, 'older'));
    expect(context.last.id).toBe('a4');
    expect(context.turns.map((turn) => turn.user.id)).toEqual(['u2', 'u3', 'u4']);
  });

  it('returns null when the newest canonical turn is incomplete', async () => {
    const messages = [...pair(1), ...pair(2)];
    expect(await load(async () => page(messages, null, new Set(['turn-1'])))).toBeNull();
  });

  it('does not expose canonical system records as user prompt context', async () => {
    const messages = [...pair(1), system('system-1', 'internal summary', 'turn-1')];
    const context = await load(async () => page(messages));
    expect(context.last.id).toBe('a1');
    expect(JSON.stringify(context)).not.toContain('internal summary');
  });

  it('keeps both sides of the newest exchange within a small model budget', async () => {
    const context = await load(async () => page([
      ...pair(1), ...pair(2), user('latest', `REQUEST_START${'u'.repeat(8000)}REQUEST_END`, 'turn-latest'),
      assistant('answer', `ANSWER_START${'a'.repeat(16000)}ANSWER_END`, 'turn-latest'),
    ]));
    for (const budget of [1_000, 4_000, 14_000, 32_000, 1_000_000]) {
      const prompt = buildAssistPrompt(context.turns, { recap: true, suggestion: true }, budget);
      expect(prompt.text.length).toBeLessThanOrEqual(Math.min(budget, 32_000));
      for (const marker of ['REQUEST_START', 'REQUEST_END', 'ANSWER_START', 'ANSWER_END']) expect(prompt.text).toContain(marker);
    }
    expect(buildAssistPrompt(context.turns, { recap: true }, 500)).toBeNull();
  });

  it('names the newest content record of a chronological HistoryPage', () => {
    const records = [...pair(1), system('system-1', 'internal', 'turn-1')];
    expect(newestContentId(records)).toBe('a1');
    expect(newestContentId([system('system-1', 'internal', 'turn-1')])).toBeNull();
    expect(newestContentId(undefined)).toBeNull();
  });

  it('refuses an unanswered canonical tail', async () => {
    const messages = [...pair(1), user('tail', 'new request', 'turn-tail')];
    expect(await load(async () => page(messages, null, new Set(['turn-1'])))).toBeNull();
  });

  it('bounds retrieval when pages contain only canonical system records', async () => {
    let calls = 0;
    const context = await load(async ({ cursor }) => {
      calls++;
      return cursor
        ? page([system(`system-${calls}`, 'internal', `turn-system-${calls}`)], `cursor-${calls}`)
        : page([system('system-1', 'internal', 'turn-system-1')], 'cursor-1');
    });
    expect(calls).toBe(8);
    expect(context).toBeNull();
  });

  it('reads settled turns before a newly sent message', async () => {
    const signal = new AbortController().signal;
    const messages = [...pair(1), ...pair(2), ...pair(3), user('new', 'fresh request', 'turn-new')];
    const turns = await loadSettledTurns({ signal, readPage: async () => page(messages, null, new Set(['turn-1', 'turn-2', 'turn-3'])) });
    expect(turns.map((turn) => turn.user.id)).toEqual(['u1', 'u2', 'u3']);
    expect(await loadSettledTurns({ signal, readPage: async () => page([user('only', 'first message', 'turn-only')], null, new Set()) })).toEqual([]);
  });

  it('keeps paging until three settled canonical turns are found', async () => {
    let calls = 0;
    const turns = await loadSettledTurns({
      signal: new AbortController().signal,
      readPage: async ({ cursor }) => {
        calls++;
        return cursor
          ? page([...pair(1), ...pair(2)])
          : page([...pair(3), user('new', 'fresh request', 'turn-new')], 'older', new Set(['turn-3']));
      },
    });
    expect(calls).toBe(2);
    expect(turns.map((turn) => turn.user.id)).toEqual(['u1', 'u2', 'u3']);
  });

  it('fails explicitly on an unavailable history page', async () => {
    await expect(loadSettledTurns({ signal: new AbortController().signal, readPage: async () => ({}) })).rejects.toThrow();
  });


  describe('record of what ran', () => {
    let partSeq = 0;
    const nextPart = () => `part-${++partSeq}`;
    const toolCall = (toolName, input = {}, status = 'completed', editPreview = undefined, toolCallId = `call-${++partSeq}`) => {
      const part = { type: 'tool_call', partId: nextPart(), toolCallId, toolName, input, status };
      if (editPreview) part.editPreview = editPreview;
      return part;
    };
    const toolResult = (toolCallId, toolName, details = {}, isError = false, errorKind = undefined) => {
      const part = {
        type: 'tool_result', partId: nextPart(), toolCallId, toolName,
        output: { content: [{ type: 'text', text: 'TOOL_OUTPUT' }], details },
        isError,
      };
      if (isError) {
        part.error = 'TOOL_ERROR';
        part.errorKind = errorKind ?? 'tool_error';
      }
      return part;
    };
    const toolPair = (toolName, input = {}, details = {}, isError = false, status = isError ? 'failed' : 'completed', editPreview = undefined, errorKind = undefined) => {
      const call = toolCall(toolName, input, status, editPreview);
      return [call, toolResult(call.toolCallId, toolName, details, isError, errorKind)];
    };
    const asyncNotice = (id, turnId, jobs) => ({
      messageId: id, sessionId: SESSION_ID, turnId, role: 'system', createdAt: 3,
      parts: [{ type: 'notice', partId: nextPart(), noticeType: 'async_job_result', level: jobs.some((j) => j.status === 'failed') ? 'error' : 'info', details: { jobs } }],
    });
    const step = (id, turnId, ...parts) => ({
      messageId: id, sessionId: SESSION_ID, turnId, role: 'assistant', createdAt: 2,
      providerId: 'provider-1', modelId: 'model-1', parts,
    });
    const FALLBACK = 'The final synthesis could not be generated. Consult the tool results.';
    const promptFor = async (records, budget = 32_000) => {
      const context = await load(async () => page(records));
      return buildAssistPrompt(context.turns, { recap: true, suggestion: true }, budget).text;
    };

    it('carries the work of a turn whose answer reports none, without outputs, contents or credentials', async () => {
      const prompt = await promptFor([
        user('u', 'Build the page', 'turn-1'),
        step('s1', 'turn-1',
          ...toolPair('write', { path: '/repo/index.html', content: 'FILE_BODY' }),
          ...toolPair('edit', { path: '/repo/src/app.js', oldText: 'OLD_BODY', newText: 'NEW_BODY' }, {}, false, 'completed', { files: [{ path: 'src/app.js', diff: 'PATCH_BODY', op: 'update' }] }),
          ...toolPair('edit', {}, {}, false, 'completed', { files: [{ path: 'src/gone.js', diff: 'PATCH_BODY', op: 'delete' }] }),
          ...toolPair('write', { path: '/repo/refused.txt', content: 'FILE_BODY' }, {}, true, 'failed')),
        step('s2', 'turn-1',
          ...toolPair('bash', { command: "cat > note.py <<'EOF'\nprint('FILE_BODY')\nEOF\npython3 note.py" }, { exitCode: 0 }),
          ...toolPair('bash', { command: 'API_KEY=SECRET_A curl -H "Authorization: Bearer SECRET_B" https://u:SECRET_C@host/ && git commit -m "SECRET_D; x"' }, { exitCode: 0 }),
          ...toolPair('bash', { command: 'mysql -pSECRET_E; login --password SECRET_F' }, { exitCode: 0 }),
          ...toolPair('eval', { code: 'CODE_BODY' }, { toolCalls: [{ tool: 'linear.save_issue', status: 'completed', input: { title: 'INPUT_BODY' } }, { tool: 'fetch', status: 'error' }] })),
        assistant('a', FALLBACK, 'turn-1'),
      ]);
      for (const shown of ['index.html', 'app.js', 'gone.js (deleted)', 'write x1 (1 failed)', 'cat > note.py, python3 note.py (last step ok)', 'git commit', 'linear.save_issue x1', 'fetch x1 (1 failed)']) expect(prompt).toContain(shown);
      expect(prompt).not.toMatch(/TOOL_OUTPUT|TOOL_ERROR|_BODY|SECRET_/);
    });

    it('treats a completed tool-only turn without prose as a settled turn', async () => {
      const records = [
        user('u1', 'Fix the bug', 'turn-1'),
        step('a1', 'turn-1', ...toolPair('edit', { path: '/repo/src/fix.ts' }, { exitCode: 0 })),
      ];
      const context = await load(async () => page(records, null, new Set(['turn-1'])));
      expect(context).not.toBeNull();
      expect(context.turns).toHaveLength(1);
      const prompt = buildAssistPrompt(context.turns, { recap: true, suggestion: true }, 32_000).text;
      expect(prompt).toContain('Files changed: fix.ts');
    });

    it.each([
      "redis-cli AUTH SECRET_G; cat > conf <<'END-CONFIG'\nsecret_body\nEND-CONFIG\nvault login s.SECRET_H",
      "cat <<'A'\nx\nA\ncat <<'B'\nA\nleaked words\nB",
      "cat <<'A'\r\nA\nleaked words\nA\r",
      'cat <<A <<B\nFILE_BODY\nA\nFILE_BODY\nB',
      "cat <<'EOF_PART'_MORE\nEOF_PART\nleaked words\nEOF_PART_MORE",
      'cat <<A <<-B\nleaked one\nB\nleaked two\nA\nleaked three\nB',
      "# don't <<-X\ncat <<EOF\nEOF\r\nleaked words\nEOF\necho 'leaked more'",
      "echo it\\'s; tool 'leaked a' # leaked b; leaked c",
      'cat <\\\n<EOF\nleaked words\nEOF',
      'echo "$(printf "\nleaked words\n")"',
      'cat <<EOF\n  EOF\nleaked words\nEOF',
      'curl https://host/$(cat SECRET_I) \'SECRET_J',
      'printf \'a\' \\\\\\\n; printf "leaked words\\nleaked more"',
    ])('drops arguments and bodies it cannot read safely: %j', async (command) => {
      const prompt = await promptFor([
        user('u', 'Go', 'turn-1'),
        step('s', 'turn-1', ...toolPair('bash', { command }, { exitCode: 0 })),
        assistant('a', FALLBACK, 'turn-1'),
      ]);
      expect(prompt).toContain('Ran, newest first: ');
      expect(prompt).not.toMatch(/_BODY|SECRET_|secret_body|leaked/);
    });

    it('reports how each command and background job ended', async () => {
      const bash = (command, details, isError = false, status = isError ? 'failed' : 'completed', errorKind = undefined) =>
        toolPair('bash', { command }, details, isError, status, undefined, errorKind);
      const prompt = await promptFor([
        user('u', 'Run them', 'turn-1'),
        step('s1', 'turn-1',
          ...bash('bun test', { exitCode: 1 }, true),
          ...bash('bun lint', { exitCode: 2 }, true),
          ...bash('bun build', {}, true)),
        step('s1b', 'turn-1', ...bash('bun check | tail', { exitCode: 0 }), ...bash('cd /repo && make it', { exitCode: 0 })),
        step('s2', 'turn-1',
          ...bash('bun lint', { exitCode: 0 }),
          ...bash('make long', { timedOut: true }, true, 'failed', 'timeout'),
          ...bash('make bg', { async: { jobId: 'sh_1', state: 'running' } })),
        step('s3', 'turn-1',
          ...bash('make dev', { async: { jobId: 'sh_2', state: 'running' } }),
          ...toolPair('task', { description: 'Write notes', prompt: 'x' }, { async: { jobId: 'ses_child', state: 'running' } })),
        asyncNotice('r1', 'turn-1', [
          { jobId: 'sh_1', status: 'failed', reportText: 'RESULT' },
          { jobId: 'ses_child', status: 'completed', reportText: 'RESULT' },
        ]),
        assistant('a', FALLBACK, 'turn-1'),
      ]);
      for (const shown of ['make dev (started in background)', 'subagent "Write notes" (finished)', 'make bg (failed)', 'make long (stopped)', 'bun lint (ok)', 'make it (ok)', 'check, tail (last step ok)']) expect(prompt).toContain(shown);
      expect(prompt).not.toContain('RESULT');
    });

    it('never turns an unchecked, failed or earlier result into another one', async () => {
      const agent = (details) => toolPair('task', { description: 'Round' }, details);
      const prompt = await promptFor([
        user('u', 'Go', 'turn-1'),
        step('s1', 'turn-1', ...agent({ async: { jobId: 'ses_c1', state: 'running' } })),
        asyncNotice('n1', 'turn-1', [{ jobId: 'ses_c1', status: 'completed', reportText: 'RESULT' }]),
        step('s2', 'turn-1', ...agent({ async: { jobId: 'ses_c2', state: 'running' } }), ...toolPair('bash', { command: 'cat | bun test | cat' }, { exitCode: 0 })),
        asyncNotice('n2', 'turn-1', [{ jobId: 'ses_c2', status: 'failed', reportText: 'RESULT' }]),
        assistant('m', FALLBACK, 'turn-1'),
        user('u2', 'More', 'turn-2'),
        step('s3', 'turn-2',
          ...toolPair('bash', { command: 'false &' }, { exitCode: 0 }),
          ...toolPair('eval', {}, { error: true, toolCalls: [{ tool: 'write', status: 'completed' }, { tool: 'fetch', status: 'running' }], files: [{ file: 'kept.txt', status: 'added' }] }, true),
          ...toolPair('eval', {}, { jobID: 'cm_1', status: 'running' }),
          ...toolPair('openchamber_image', {}, { jobID: 'im_1', status: 'running' }),
          ...toolPair('bash', { command: 'cd gone && bun test' }, { exitCode: 1 }, true),
          ...toolPair('bash', { command: 'bun lint || true' }, { exitCode: 0 })),
        step('s4', 'turn-2', ...agent({ async: { jobId: 'ses_c3', state: 'running' } })),
        asyncNotice('n4', 'turn-2', [
          { jobId: 'ses_c3', status: 'cancelled', reportText: 'RESULT' },
          { jobId: 'im_1', status: 'completed', reportText: 'RESULT' },
          { jobId: 'cm_1', status: 'failed', reportText: 'RESULT' },
        ]),
        assistant('a', FALLBACK, 'turn-2'),
      ]);
      for (const shown of ['"Round" (finished)', '"Round" (failed)', 'false (result unknown)', 'eval job (failed)', 'openchamber_image job (finished)', 'bun test (a step failed, exit 1)', 'bun lint (result unknown)', 'cat, bun test (result unknown)', '"Round" (stopped)', 'eval x1 (1 failed)', 'fetch (unfinished) x1', 'kept.txt']) expect(prompt).toContain(shown);
    });

    it('says when nothing ran', async () => {
      expect(await promptFor(pair(1))).toContain('from the session record:\nnone');
    });

    it('never cuts through a step in a small budget', async () => {
      const ran = ['build', 'lint', 'check', 'smoke', 'types', 'bench'].flatMap((name, i) =>
        toolPair('bash', { command: `bun run ${name}` }, { exitCode: i % 2 }, i % 2 !== 0));
      const long = ['x', 'y', 'z'].flatMap((name) => [
        ...toolPair('write', { path: `/repo/${name.repeat(100)}.ts` }),
        ...toolPair(name.repeat(100), {}, {}, true),
      ]);
      const turn = (...parts) => [user('u', 'Go', 'turn-1'), step('s', 'turn-1', ...parts), assistant('a', 'x'.repeat(4_000), 'turn-1')];
      const commandsIn = (prompt) => prompt.match(/Ran, newest first: (.*)/)[1].split('; ');
      const whole = commandsIn(await promptFor(turn(...ran)));
      expect(whole.length).toBe(6);

      let previous = 0;
      for (let budget = 1_000; budget <= 2_500; budget += 50) {
        const commands = commandsIn(await promptFor(turn(...ran, ...long), budget));
        const named = commands.filter((entry) => !entry.startsWith('+'));
        expect(named).toEqual(whole.slice(0, named.length));
        expect(commands.length > named.length).toBe(named.length < 6);
        expect(named.length).toBeGreaterThanOrEqual(previous);
        previous = named.length;
      }
      expect(commandsIn(await promptFor(turn(...ran), 1_500))).toEqual(whole);
    });

    it('adds a bounded amount per turn however much ran, and fits a small budget', async () => {
      const many = Array.from({ length: 300 }, (_, i) => [
        ...toolPair('write', { path: `/repo/${'f'.repeat(300)}${i}.ts` }),
        ...toolPair('bash', { command: `program${i} ${'w'.repeat(300)} && next${i}` }, { exitCode: 0 }),
        ...toolPair(`server_${i}_${'t'.repeat(300)}`, {}),
      ]).flat();
      const records = [user('u', 'Go', 'turn-1'), step('s', 'turn-1', ...many), assistant('a', FALLBACK, 'turn-1')];
      const bare = await promptFor([user('u', 'Go', 'turn-1'), assistant('a', FALLBACK, 'turn-1')]);
      expect((await promptFor(records)).length - bare.length).toBeLessThan(550);
      for (const budget of [1_000, 1_500]) {
        const text = await promptFor(records, budget);
        expect(text.length).toBeLessThanOrEqual(budget);
        expect(text).toContain('Go');
      }
    });
  });
  it('excerpts from both ends', () => {
    expect(excerpt('abcdef', 10)).toBe('abcdef');
    const trimmed = excerpt(`START${'x'.repeat(500)}END`, 100);
    expect(trimmed.length).toBeLessThanOrEqual(100);
    expect(trimmed).toMatch(/^START/);
    expect(trimmed).toMatch(/END$/);
  });
});
