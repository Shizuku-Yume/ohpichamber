import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { JudgmentRequestBodySchema, JudgmentResponseBodySchema } from '@ohpichamber/agent-contract';
import { ProjectionError } from '../projection/journal.ts';
import type { CompletionWorkerBootstrap } from '../protocol.ts';
import { WorkerOperationSchema } from '../protocol.ts';
import { StatelessWorker } from './stateless.ts';

beforeEach(resetSettingsForTest);
afterEach(resetSettingsForTest);

const state = { objective: 'Ship the feature', done: ['read the code'], remaining: ['write tests'] };
const questions = {
  all_done: {
    type: 'noul' as const,
    instructions: 'The objective is fully achieved by the work done so far.',
    criteria: { true: 'Every part of the objective is finished and verified.', false: 'Anything in the objective is still missing.' },
  },
  verdict: {
    type: 'choice' as const,
    instructions: 'How should the session proceed?',
    criteria: { continue: 'Work remains the agent can do.', pause: 'The user must act first.' },
  },
  confidence_level: {
    type: 'score' as const,
    instructions: 'How confident is the assessment?',
    criteria: ['guessing', 'certain'],
  },
};
const body = { purpose: 'session-work', state, questions };

test('the judgment wire boundary accepts noul, choice and score questions and rejects box questions', () => {
  const parsed = JudgmentRequestBodySchema.parse(JSON.parse(JSON.stringify(body)));
  expect(parsed).toEqual(body);
  expect(JudgmentRequestBodySchema.safeParse({ ...body, purpose: '' }).success).toBe(false);
  expect(JudgmentRequestBodySchema.safeParse({ ...body, state: 42 }).success).toBe(false);
  expect(JudgmentRequestBodySchema.safeParse({ ...body, state, questions, workspaceId: 'workspace_1' }).success).toBe(false);
  const box = { ...body, questions: { ...questions, target: { type: 'box', instructions: 'Where is the button?', image: 0 } } };
  expect(JudgmentRequestBodySchema.safeParse(box).success).toBe(false);
});

test('the judgment operation envelope round-trips through the worker operation union', () => {
  const operation = { type: 'judgment' as const, operation: { type: 'judgment.judge' as const, request: body } };
  expect(WorkerOperationSchema.parse(JSON.parse(JSON.stringify(operation)))).toEqual(operation);
  const result = {
    answers: {
      all_done: { type: 'noul' as const, noul: 0.2 },
      verdict: { type: 'choice' as const, choice: 'continue', probabilities: { continue: 0.8, pause: 0.2 }, confidence: 0.6 },
      confidence_level: { type: 'score' as const, score: 0.9, probabilities: { '0': 0.55, '1': 0.45 }, confidence: 0.1 },
    },
  };
  expect(JudgmentResponseBodySchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  // A box answer never becomes a wire success: box questions cannot be asked here.
  expect(JudgmentResponseBodySchema.safeParse({
    answers: { target: { type: 'box', box: { top: 0, bottom: 1, left: 0, right: 1 }, confidence: 0.5 } },
  }).success).toBe(false);
});

test('the stateless worker dispatches judgment operations and surfaces an unresolvable judge as a problem, never an empty success', async () => {
  const root = await mkdtemp(join(tmpdir(), 'stateless-judgment-'));
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDirectory, { recursive: true });
  const bootstrap: CompletionWorkerBootstrap = {
    type: 'completion.bootstrap', workerGeneration: 'judgment-generation',
    authorizationRootId: 'judgment-owner',
    workspaceId: 'judgment-workspace', projectId: 'judgment-project', cwd,
    agentDirectory, agentDirectoryId: 'judgment-agent', catalogRevision: '0',
  };
  let worker: StatelessWorker | undefined;
  try {
    worker = await StatelessWorker.open(bootstrap);
    // The fixture environment has no provider credentials, so no judge role
    // candidate resolves: the dispatch itself is what this asserts, ending in
    // the operation's problem rather than a fabricated empty answer map.
    const failure = await worker.operation({
      type: 'judgment',
      operation: { type: 'judgment.judge', request: body },
    }).then(
      () => { throw new Error('A judge without candidates must not answer'); },
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ProjectionError);
    expect((failure as ProjectionError).status).toBe(503);
    expect((failure as ProjectionError).code).toBe('MODEL_UNAVAILABLE');
    expect((failure as ProjectionError).message).toContain('no judge model available');
  } finally {
    await worker?.close();
    await rm(root, { recursive: true, force: true });
  }
});
