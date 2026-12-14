import { beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { overrides } from '../../../../../package.json';
import {
    askAnswers,
    categorizeTool,
    describeTaskResultWithSubagents,
    flatScalarInputRows,
    getToolOneLineDescription,
    isRawInputSuppressedTool,
    isSubagentTool,
    isVibeSubagentTool,
    KNOWN_TOOL_NAMES,
    OMP_TOOL_NAMES,
    toolPresentation,
} from './index';

const known = (name: string): boolean => (KNOWN_TOOL_NAMES as readonly string[]).includes(name);

/**
 * The registry is only as good as its coverage: a tool OMP ships that the
 * registry never heard of falls back to a wrench and its raw name. These tests
 * read OMP's own name lists out of the pinned tarball, so an OMP upgrade that
 * adds a tool fails here instead of silently degrading the chat.
 */
const REPO_ROOT = new URL('../../../../../', import.meta.url);

const tarball = (name: '@oh-my-pi/pi-coding-agent'): string => {
    const pin = overrides[name];
    if (!pin.startsWith('file:vendor/omp/')) throw new Error(`No vendored tarball pin for ${name}`);
    return fileURLToPath(new URL(pin.slice('file:'.length), REPO_ROOT));
};

/** The string literals of a `const NAME = [...] as const` list in OMP's source. */
const nameList = (source: string, constant: string): string[] => {
    const start = source.indexOf(`export const ${constant}`);
    expect(start).toBeGreaterThanOrEqual(0);
    const end = source.indexOf('] as const', start);
    expect(end).toBeGreaterThan(start);
    return [...source.slice(start, end).matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '');
};

const presenterModules = (indexSource: string, directory: string): string[] => {
    const modules = [...indexSource.matchAll(/import\s+["']\.\/([^"']+)["']/g)].map((match) => match[1] ?? '');
    expect(modules.length).toBeGreaterThan(15);
    return modules.map((spec) => {
        const candidates = [
            `package/src/ui/tools/${spec}.tsx`,
            `package/src/ui/tools/${spec}.ts`,
            `package/src/ui/tools/${spec}/index.tsx`,
            `package/src/ui/tools/${spec}/index.ts`,
        ];
        const resolved = candidates.find((candidate) => existsSync(join(directory, candidate)));
        if (!resolved) {
            throw new Error(`Could not resolve presenter module ./${spec} in @oh-my-pi/pi-coding-agent`);
        }
        return resolved;
    });
};

/** The tool names registered in OMP's pi-coding-agent UI presenter modules. */
const presenterNames = (source: string): string[] =>
    [...source.matchAll(/\bregisterToolPresenter\(\s*["']([^"']+)["']/g)].map((match) => match[1] ?? '');

interface OmpToolNames {
    builtin: string[];
    hidden: string[];
    presenters: string[];
}

const ompNames = (): OmpToolNames => {
    const archive = tarball('@oh-my-pi/pi-coding-agent');
    // Scan the pinned archive once, not once per member or assertion.
    const directory = mkdtempSync(join(tmpdir(), 'ohpichamber-tool-coverage-'));
    try {
        const builtinPath = 'package/src/tools/builtin-names.ts';
        const result = spawnSync('tar', ['-xzf', archive, '-C', directory, builtinPath, 'package/src/ui/tools'], { encoding: 'utf8' });
        if (result.status !== 0) throw new Error(`tar failed: ${result.error?.message ?? result.stderr}`);
        const read = (path: string) => readFileSync(join(directory, path), 'utf8');
        const codingAgent = read(builtinPath);
        expect(read('package/src/ui/tools/registry.ts')).toContain('export function registerToolPresenter');
        const modules = presenterModules(read('package/src/ui/tools/index.ts'), directory);
        return {
            builtin: nameList(codingAgent, 'BUILTIN_TOOL_NAMES'),
            hidden: nameList(codingAgent, 'HIDDEN_TOOL_NAMES'),
            presenters: modules.flatMap((path) => presenterNames(read(path))),
        };
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
};

/** The fork's own tools: the Agent Service registers these beside OMP's. */
const HOST_TOOL_NAMES = ['ohpichamber', 'ohpichamber_knowledge', 'web', 'notify', 'ohpichamber_render', 'ohpichamber_workflow', 'ohpichamber_usage'] as const;

describe('OMP tool presentation coverage', () => {
    let names: OmpToolNames;
    beforeAll(() => { names = ompNames(); });

    test('resolve, reject, and propose parse OMP reason/title and details.action without inventing malformed values', () => {
        const propose = toolPresentation('propose');
        expect(propose.label).toBe('Propose');
        expect(propose.describeCall({ title: 'auth-refactor-plan' })).toBe('auth-refactor-plan');
        expect(propose.describeResult({ title: 'auth-refactor-plan', planExists: true })).toBe('auth-refactor-plan');
        expect(propose.describeResult({ action: 'accepted' })).toBe('accepted');
        expect(propose.describeCall({})).toBeNull();
        expect(propose.describeResult({ action: 17 })).toBeNull();

        const resolve = toolPresentation('resolve');
        expect(resolve.label).toBe('Resolve');
        expect(resolve.describeCall({ reason: 'Apply the verified patch to auth.ts' })).toBe('Apply the verified patch to auth.ts');
        expect(resolve.describeResult({ action: 'apply', reason: 'Apply the verified patch to auth.ts', sourceToolName: 'edit' })).toBe('apply');

        const reject = toolPresentation('reject');
        expect(reject.label).toBe('Reject');
        expect(reject.describeCall({ reason: 'Wrong target branch' })).toBe('Wrong target branch');
        expect(reject.describeResult({ action: 'discard', reason: 'Wrong target branch' })).toBe('discard');
    });

    test('every OMP builtin and hidden tool has a registry entry', () => {
        const { builtin, hidden } = names;
        expect(builtin.length).toBeGreaterThan(25);
        expect(hidden).toContain('video_read');
        expect(builtin).toContain('gitlab');
        expect([...builtin, ...hidden].filter((name) => !known(name))).toEqual([]);
    });

    test('every tool pi-coding-agent registers a UI presenter for has a registry entry', () => {
        const { presenters } = names;
        expect(presenters.length).toBeGreaterThan(20);
        expect(presenters).toContain('gitlab');
        expect(presenters.filter((name) => !known(name))).toEqual([]);
    });

    test('the advisor and the fork host tools are covered', () => {
        for (const name of ['advise', ...HOST_TOOL_NAMES]) {
            expect(`${name}: ${known(name)}`).toBe(`${name}: true`);
        }
    });

    test('every entry carries a label, an icon, a grouping class and both describers', () => {
        for (const name of KNOWN_TOOL_NAMES) {
            const entry = toolPresentation(name);
            expect(`${name}: ${entry.label.trim().length > 0}`).toBe(`${name}: true`);
            expect(`${name}: ${entry.icon.trim().length > 0}`).toBe(`${name}: true`);
            expect(`${name}: ${['read', 'search', 'call'].includes(entry.group)}`).toBe(`${name}: true`);
            expect(`${name}: ${typeof entry.describeCall}`).toBe(`${name}: function`);
            expect(`${name}: ${typeof entry.describeResult}`).toBe(`${name}: function`);
        }
    });

    test('no invented tool names: fetch is a pipeline, not a tool', () => {
        expect(KNOWN_TOOL_NAMES).not.toContain('fetch');
        expect(OMP_TOOL_NAMES).not.toContain('fetch');
    });

    test('MCP fallback prettifies server and tool from name or details into server: tool', () => {
        const fromName = toolPresentation('mcp__server_custom');
        expect(fromName.label).toBe('server: custom');
        expect(fromName.icon).toBe('tools');
        expect(fromName.describeCall({ anything: 'x' })).toBeNull();

        const fromDoubleSep = toolPresentation('mcp__playwright__browser_click');
        expect(fromDoubleSep.label).toBe('playwright: browser_click');

        const fromDetails = toolPresentation('mcp__github_create_issue', {
            serverName: 'github',
            mcpToolName: 'create_issue',
        });
        expect(fromDetails.label).toBe('github: create_issue');
    });

    test('a runtime alias reads as its base tool', () => {
        expect(toolPresentation('runtime.read:2').label).toBe('Read');
        expect(toolPresentation('search').label).toBe('Grep');
    });

    test('todo progress counts completed and abandoned tasks as closed across phases', () => {
        const todo = toolPresentation('todo');
        expect(todo.describeResult({
            phases: [
                { name: 'Plan', tasks: [{ content: 'Done', status: 'completed' }, { content: 'Dropped', status: 'abandoned' }] },
                { name: 'Verify', tasks: [{ content: 'Working', status: 'in_progress' }, { content: 'Next', status: 'pending' }] },
            ]
        })).toBe('2/4');
        expect(todo.describeResult({ phases: [] })).toBeNull();
        expect(todo.describeResult({})).toBeNull();
    });

    test('act is a browser/computer prelude operation inside eval, not a native tool', () => {
        expect(OMP_TOOL_NAMES).not.toContain('act');
        expect(toolPresentation('eval').describeResult({
            cells: [{ statusEvents: [
                { op: 'browser', detail: 'tab.act("Next")' },
                { op: 'computer', detail: 'win.act("Save")' },
            ] }],
        })).toBe('1 cell · 2 tool calls');
    });

    test('GitLab summarizes the operation and target, not note bodies or CI logs', () => {
        const gitlab = toolPresentation('runtime.gitlab:2');
        expect(gitlab.label).toBe('GitLab');
        expect(gitlab.icon).toBe('git-repository');
        expect(categorizeTool('gitlab')).toBe('web_and_external');
        expect(getToolOneLineDescription('gitlab')).toContain('GitLab');
        expect(gitlab.describeCall({ op: 'mr_note', repo: 'group/app', mr: '!42', body: 'draft' })).toBe('mr_note · group/app · !42');
        expect(gitlab.describeCall({ op: 'mr_checkout', mr: ['!1', '!2'] })).toBe('mr_checkout · !1, !2');
        expect(gitlab.describeCall({ op: 'pipeline_watch', pipeline: '24' })).toBe('pipeline_watch · 24');
        expect(gitlab.describeResult({ watch: { state: 'watching', status: 'running' } })).toBe('running');
        expect(gitlab.describeResult({
            status: 'failed', failedJobs: ['test'], watch: { failedLogs: [{ tail: 'log' }] },
        })).toBe('failed · 1 failed');
        expect(gitlab.describeResult({ status: 123 })).toBeNull();
        expect(toolPresentation('github').describeResult({ conclusion: 'success', status: 'completed' })).toBe('success');
    });

    test('native video_read uses snake-case arguments and camel-case metadata, never a file path', () => {
        const video = toolPresentation('video_read');
        expect(video.label).toBe('Video Read');
        expect(video.icon).toBe('file-video');
        expect(categorizeTool('video_read')).toBe('files_and_search');
        expect(getToolOneLineDescription('video_read')).toContain('video');
        expect(video.describeCall({ action: 'metadata', video_id: 'v1', path: 'unused' })).toBe('metadata · v1');
        expect(video.describeCall({ action: 'read', video_id: 'v1', start_seconds: 0, end_seconds: 2.5 })).toBe('read · v1 · 0–2.5s');
        expect(video.describeResult({ action: 'read', frameCount: 2, hasAudio: true })).toBe('2 images · Audio ✓');
        expect(video.describeResult({ action: 'metadata', hasAudio: false })).toBe('Audio ✗');
        expect(video.describeResult({ diagnostic: 'Unknown video_id.', frameCount: 2 })).toBe('Unknown video_id.');
        expect(video.describeResult({ frameCount: '2' })).toBeNull();
    });

    test('Bash ignores retired async input, keeping actual job, exit and service details separate', () => {
        const bash = toolPresentation('bash');
        expect(bash.describeCall({ command: 'echo ok', notify: 'ok' })).toBe('echo ok');
        expect(bash.describeCall({ command: 'echo ok', async: true })).toBe('echo ok');
        expect(bash.describeResult({ async: true })).toBeNull();
        expect(bash.describeResult({ async: true, exitCode: 2 })).toBe('exit 2');
        expect(bash.describeResult({ exitCode: 0 })).toBe('exit 0');
        expect(bash.describeResult({
            backgroundJobs: [{ id: 'j1', label: 'private command' }, { id: 'j2' }], exitCode: 7,
        })).toBe('Background job: j1, j2 · exit 7');
        expect(bash.describeResult({ outputIncomplete: true })).toBe('Output was truncated');
        const async = { jobId: 'job-42', state: 'running', type: 'bash' };
        expect(bash.describeResult({ async })).toBe('job job-42 · running');
        expect(bash.describeResult({ async, exitCode: 1 })).toBe('exit 1');
        expect(bash.describeResult({ async, timedOut: true })).toBe('timed out');
        expect(bash.describeResult({
            service: { name: 'dev-server', state: 'running', ready: true, timedOut: false, pid: 1234 },
        })).toBe('service dev-server · ready · pid 1234');
    });

    test('tts presentation and permission group are registered', () => {
        const tts = toolPresentation('tts');
        expect(tts.label).toBe('Speech generation');
        expect(tts.icon).toBe('volume-up');
        expect(tts.describeCall({ output_path: 'out/hello.mp3', text: 'Hello' })).toBe('out/hello.mp3');
        expect(tts.describeResult({ codec: 'mp3', voiceId: 'eve', bytes: 2048 })).toBe('MP3 · eve · 2048 bytes');
    });

    test('askAnswers parses HTML form { data, notes, timedOut } outcomes', () => {
        expect(categorizeTool('tts')).toBe('execution');
        expect(getToolOneLineDescription('tts')).toBe('Synthesize speech audio from text');
        expect(askAnswers({
            data: { db: 'postgres', tags: ['api', 'cli'] },
            notes: [{ name: 'db', question: 'Which database?', option: 'postgres', value: 'postgres', text: 'Primary store' }],
            timedOut: true,
        })).toEqual([
            { question: 'Which database?', answer: 'postgres', note: 'postgres: Primary store', timedOut: true },
            { question: 'tags', answer: 'api, cli', timedOut: true },
        ]);
        expect(toolPresentation('ask').describeResult({
            data: { db: 'postgres', blank: '' },
            timedOut: true,
        })).toBe('timed out · 1/2 answered');
    });

    test('task.describeCall supports intent, single, and OMP 19.1 batch inputs', () => {
        const task = toolPresentation('task');
        expect(task.describeCall({
            i: 'Auditing tool cards...',
            context: 'Shared',
            tasks: [{ name: 'A', agent: 'scout', task: 'Inspect' }],
        })).toBe('Auditing tool cards');
        expect(task.describeCall({
            context: 'Shared',
            tasks: [
                { name: 'ScoutA', agent: 'scout', task: 'Read A', solutionSpace: 'narrow' },
                { name: 'WorkerB', agent: 'task', task: 'Fix B', solutionSpace: 'narrow' },
            ],
        })).toBe('2 subagents (scout, task)');
        expect(task.describeCall({
            context: 'Shared',
            tasks: [{ name: 'Solo', agent: 'scout', task: 'Read A' }],
        })).toBe('Solo');
        expect(task.describeCall({
            context: 'Shared',
            tasks: [{ agent: 'scout', task: 'Read A' }],
        })).toBe('1 subagent (scout)');
        expect(task.describeCall({ agent: 'scout', task: 'Inspect auth' })).toBe('Inspect auth');
    });

    test('taskSummary and waitSummary report async progress and jobs when results is empty', () => {
        const task = toolPresentation('task');
        expect(task.describeResult({
            results: [],
            progress: [{ id: 'a1', agent: 'scout', status: 'running' }, { id: 'a2', agent: 'task', status: 'pending' }],
            async: { state: 'running', jobId: 'a1', type: 'task' },
        })).toBe('2 subagents · running');
        expect(task.describeResult({
            results: [],
            progress: [{ id: 'a1', agent: 'scout', status: 'failed' }],
            async: { state: 'failed', jobId: 'a1', type: 'task' },
        })).toBe('1 subagent · failed');
        expect(task.describeResult({
            results: [{ id: 'a1' }, { id: 'a2' }],
        })).toBe('2 subagents');

        const wait = toolPresentation('wait');
        expect(wait.describeCall({ i: 'Waiting for scouts...' })).toBe('Waiting for scouts');
        expect(wait.describeResult({
            op: 'wait',
            jobs: [{ id: 'j1', status: 'running' }, { id: 'j2', status: 'completed' }],
        })).toBe('2 jobs (1 running)');
        expect(wait.describeResult({ op: 'wait', jobs: [], interrupted: true })).toBe('interrupted');
    });

    test('describeTaskResultWithSubagents prefers authoritative store and report statuses over frozen spawn details', () => {
        const frozenRunning = {
            results: [],
            progress: [{ id: 'BetaWorker-3', agent: 'task', status: 'running' }],
            async: { state: 'running', jobId: 'BetaWorker-3', type: 'task' },
        };
        expect(describeTaskResultWithSubagents(
            frozenRunning,
            [{ id: 'BetaWorker-3', status: 'cancelled' }],
        )).toBe('1 subagent · cancelled');

        const batchFrozen = {
            results: [],
            progress: [
                { id: 'AlphaScout', agent: 'scout', status: 'running' },
                { id: 'BetaWorker-2', agent: 'task', status: 'pending' },
            ],
            async: { state: 'running', jobId: 'AlphaScout', type: 'task' },
        };
        expect(describeTaskResultWithSubagents(
            batchFrozen,
            [
                { id: 'AlphaScout', status: 'completed' },
                { id: 'BetaWorker-2', status: 'running' },
            ],
        )).toBe('2 subagents · running');
        expect(describeTaskResultWithSubagents(
            batchFrozen,
            [
                { id: 'AlphaScout', status: 'completed' },
                { id: 'BetaWorker-2', status: 'completed' },
            ],
        )).toBe('2 subagents · completed');
        expect(describeTaskResultWithSubagents(
            batchFrozen,
            [],
            new Map([['AlphaScout', 'completed'], ['BetaWorker-2', 'failed']]),
        )).toBe('2 subagents · failed');
        expect(describeTaskResultWithSubagents(
            batchFrozen,
            [],
            new Map([['AlphaScout', 'completed']]),
        )).toBe('2 subagents · running');
        expect(describeTaskResultWithSubagents(
            { results: [{ id: 'a1' }, { id: 'a2' }] },
            [{ id: 'a1', status: 'running' }],
        )).toBe('2 subagents');
    });

    test('vibe_* tools describe OMP 19.1 inputs and details accurately', () => {
        const spawn = toolPresentation('vibe_spawn');
        expect(spawn.describeCall({ cli: 'fast', name: 'home-disk-usage', prompt: 'Check /home usage' })).toBe('fast · home-disk-usage');
        expect(spawn.describeCall({ cli: 'good', prompt: 'Inspect auth\nLine two' })).toBe('good · Inspect auth');
        expect(spawn.describeResult({
            op: 'spawn',
            screens: [],
            spawned: { id: 'home-disk-usage', cli: 'fast', jobId: 'job-1' },
        })).toBe('home-disk-usage · fast');

        const send = toolPresentation('vibe_send');
        expect(send.describeCall({ session: 'home-disk-usage', message: 'Check /var too\nThen summarize' })).toBe('→ home-disk-usage · Check /var too');
        expect(send.describeResult({
            op: 'send',
            screens: [],
            send: { id: 'home-disk-usage', mode: 'steered' },
        })).toBe('home-disk-usage · steered');

        const wait = toolPresentation('vibe_wait');
        expect(wait.describeCall({ sessions: ['worker-a', 'worker-b'], timeout: 30 })).toBe('worker-a, worker-b');
        expect(wait.describeCall({ timeout: 45 })).toBe('45s');
        expect(wait.describeResult({
            op: 'wait',
            screens: [],
            wait: {
                settled: [{ id: 'worker-a', jobId: 'j1', status: 'completed' }],
                stillRunning: ['worker-b'],
                timedOut: true,
            },
        })).toBe('1 settled · 1 running · timed out');

        const kill = toolPresentation('vibe_kill');
        expect(kill.describeCall({ session: 'worker-a' })).toBe('worker-a');
        expect(kill.describeResult({
            op: 'kill',
            screens: [],
            killed: { id: 'worker-a', cancelledTurn: true },
        })).toBe('worker-a · killed · cancelled turn');
        expect(kill.describeResult({
            op: 'kill',
            screens: [],
            killed: { id: 'worker-b', cancelledTurn: false },
        })).toBe('worker-b · killed');

        const list = toolPresentation('vibe_list');
        expect(list.describeCall({})).toBe('');
        expect(list.describeResult({
            op: 'list',
            screens: [
                { id: 'w1', cli: 'fast', state: 'running', turns: 1, queued: 0, trace: [], outputTail: [] },
                { id: 'w2', cli: 'good', state: 'idle', turns: 2, queued: 0, trace: [], outputTail: [] },
            ],
        })).toBe('2 sessions · 1 active');
        expect(list.describeResult({ op: 'list', screens: [] })).toBe('0 sessions');
    });

    test('yield, think, new_context, report_issue, glob, generate_image, and ohpichamber_usage presentations match OMP 19.1 shapes', () => {
        const yieldTool = toolPresentation('yield');
        expect(yieldTool.describeCall({ type: ['findings', 'summary'], data: { ok: true } })).toBe('findings, summary');
        expect(yieldTool.describeCall({ key: 2, data: 'done' })).toBe('#2');
        expect(yieldTool.describeResult({ status: 'success', type: 'summary' })).toBe('success · summary');

        const think = toolPresentation('think');
        expect(think.describeCall({ thoughts: 'First check the lock\nThen verify callers' })).toBe('First check the lock');
        expect(think.describeResult({ recorded: true })).toBe('recorded');

        const newContext = toolPresentation('new_context');
        expect(newContext.describeCall({})).toBeNull();
        expect(newContext.describeResult({ requested: true })).toBe('requested');

        const reportIssue = toolPresentation('report_issue');
        expect(reportIssue.describeCall({ report: 'grep: misses multiline matches\nwith CRLF' })).toBe('grep: misses multiline matches');

        const glob = toolPresentation('glob');
        expect(glob.describeCall({ pattern: '*.ts', path: 'packages/ui' })).toBe('*.ts in packages/ui');
        expect(glob.describeCall({ path: 'packages/ui/*.ts' })).toBe('packages/ui/*.ts');

        const generateImage = toolPresentation('generate_image');
        expect(generateImage.describeCall({ subject: 'Mountain sunrise', action: 'glowing' })).toBe('Mountain sunrise');
        expect(generateImage.describeResult({
            provider: 'openai',
            model: 'gpt-image-1',
            imageCount: 2,
            imagePaths: ['/tmp/1.png', '/tmp/2.png'],
        })).toBe('2 images · openai/gpt-image-1');

        const usage = toolPresentation('ohpichamber_usage');
        expect(usage.label).toBe('Usage');
        expect(usage.icon).toBe('bar-chart');
        expect(usage.describeCall({ action: 'usage.read', input: { providerId: 'claude' } })).toBe('usage.read: claude');
        expect(usage.describeResult({ providers: [] })).toBe('1 fields');
    });

    test('subagent linking, raw input suppression, and flat scalar row helpers', () => {
        expect(isSubagentTool('task')).toBe(true);
        expect(isSubagentTool('vibe_spawn')).toBe(false);
        expect(isVibeSubagentTool('vibe_spawn')).toBe(true);
        expect(isVibeSubagentTool('runtime.vibe_spawn:1')).toBe(true);
        expect(isVibeSubagentTool('task')).toBe(false);

        for (const name of [
            'vibe_spawn', 'vibe_send', 'vibe_wait', 'vibe_kill', 'vibe_list',
            'task', 'wait', 'todo', 'ast_edit', 'retain', 'recall', 'reflect',
            'learn', 'memory_edit', 'generate_image', 'yield', 'think',
            'report_issue', 'resolve', 'reject', 'propose', 'checkpoint',
            'rewind', 'goal', 'debug', 'github', 'security_scan', 'new_context',
        ]) {
            expect(`${name}: ${isRawInputSuppressedTool(name)}`).toBe(`${name}: true`);
        }
        expect(isRawInputSuppressedTool('bash')).toBe(false);
        expect(isRawInputSuppressedTool('mcp__github_get_issue')).toBe(false);

        expect(flatScalarInputRows({ repo: 'owner/name', limit: 25, draft: false, i: 'ignored' })).toEqual([
            { key: 'repo', value: 'owner/name' },
            { key: 'limit', value: '25' },
            { key: 'draft', value: 'false' },
        ]);
        expect(flatScalarInputRows({ i: 'only intent' })).toBeNull();
        expect(flatScalarInputRows({ nested: { a: 1 } })).toBeNull();
        expect(flatScalarInputRows({ list: ['a'] })).toBeNull();
        expect(flatScalarInputRows({})).toBeNull();
    });

    test('autoresearch tools describe 19.2.1 inputs, details, and permission groups', () => {
        const initExp = toolPresentation('init_experiment');
        expect(initExp.label).toBe('Init experiment');
        expect(initExp.icon).toBe('flask');
        expect(initExp.describeCall({ name: 'Parser speed', primary_metric: 'latency' })).toBe('Parser speed');
        expect(initExp.describeResult({ state: { name: 'Parser speed', metricName: 'latency' } })).toBe('Parser speed · latency');
        expect(categorizeTool('init_experiment')).toBe('planning_and_memory');
        expect(getToolOneLineDescription('init_experiment')).toBe('Initialize or reconfigure an autoresearch experiment session');

        const runExp = toolPresentation('run_experiment');
        expect(runExp.label).toBe('Run experiment');
        expect(runExp.icon).toBe('test-tube');
        expect(runExp.describeCall({ timeout_seconds: 120 })).toBe('120s');
        expect(runExp.describeResult({ phase: 'running', elapsed: '4s' })).toBe('running · 4s');
        expect(runExp.describeResult({
            runNumber: 3,
            passed: true,
            crashed: false,
            timedOut: false,
            durationSeconds: 1.25,
            parsedPrimary: 12.5,
            metricName: 'latency',
            metricUnit: 'ms',
        })).toBe('passed · 1.3s · latency=12.5ms');
        expect(runExp.describeResult({
            runNumber: 4,
            passed: false,
            crashed: true,
            timedOut: false,
            exitCode: 2,
            durationSeconds: 0.4,
        })).toBe('crashed · exit 2 · 0.4s');
        expect(runExp.describeResult({ runNumber: 5, passed: false, crashed: true, timedOut: true, durationSeconds: 600 })).toBe('timed out · 600.0s');
        expect(categorizeTool('run_experiment')).toBe('execution');

        const logExp = toolPresentation('log_experiment');
        expect(logExp.label).toBe('Log experiment');
        expect(logExp.icon).toBe('line-chart');
        expect(logExp.describeCall({ status: 'keep', description: 'Inline hot loop' })).toBe('keep · Inline hot loop');
        expect(logExp.describeResult({
            experiment: { status: 'keep', description: 'Inline hot loop', metric: 10.2 },
            state: { metricName: 'latency', metricUnit: 'ms' },
        })).toBe('keep · latency=10.2ms');
        expect(categorizeTool('log_experiment')).toBe('planning_and_memory');

        const updateNotes = toolPresentation('update_notes');
        expect(updateNotes.label).toBe('Update notes');
        expect(updateNotes.icon).toBe('sticky-note');
        expect(updateNotes.describeCall({ append_idea: 'Try SIMD scanning' })).toBe('Try SIMD scanning');
        expect(updateNotes.describeResult({ notes: '## Ideas\n- Try SIMD scanning' })).toBe('## Ideas');
        expect(categorizeTool('update_notes')).toBe('planning_and_memory');
    });
});
