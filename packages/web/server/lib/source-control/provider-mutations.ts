import { problem, problemCodeForStatus } from '../shared/http-problem.js';
import {
  errorDetail, failureExtras, hasCodePrefix, logFailureCause, operationError, presentedErrorBody, problemTitle, reasonDetails,
  sendFailureProblem,
} from './problem-fields.js';
import { mutationReceipt } from './mutation-executor.js';
import { classifyMutationError } from './mutation-classification.js';
import { isProviderUserId } from './provider-id.js';
import { assertMutationContextObject } from './binding-input.js';
import type { SourceControlJson } from 'ohpichamber-sdk';
import type { Response } from '../shared/http-contracts.js';
import type { AccountIdentity, ProviderMutationContext } from './provider-contract.js';
import type { createMutationExecutor } from './mutation-executor.js';
import type { MutationRecord } from './mutation-storage.js';
import type { RegisteredMutationInput, RegisteredProvider } from './provider-registry.js';

type RegisteredMutations = NonNullable<RegisteredProvider['mutations']>;
type ResolvedMutation = Awaited<ReturnType<RegisteredMutations['resolveTarget']>>;
type MutationExecutor = Pick<ReturnType<typeof createMutationExecutor>, 'read' | 'execute'>;
type SessionResolver = (impl: RegisteredProvider, instance: string, accountId: string) => ReturnType<RegisteredProvider['auth']['resolveAccount']>;

interface StartedMutation { settle: (() => void) | null }
const isProjectKey = (value: string): value is 'id' | 'owner' | 'name' => ['id', 'owner', 'name'].includes(value);
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

const mutationConflict = () => Object.assign(
  new Error('Source control mutation idempotency key was already used with different input'),
  { code: 'SOURCE_CONTROL_MUTATION_CONFLICT', status: 409 },
);

const requireReplayMatch = (record: MutationRecord, kind: string, actor: AccountIdentity, context: ProviderMutationContext) => {
  if (record.kind !== kind
    || record.actor?.provider !== actor.provider
    || record.actor?.instance !== actor.instance
    || record.actor?.accountId !== actor.accountId
    || record.target?.repositoryId !== context.repositoryId
    || record.target?.bindingRevision !== context.bindingRevision
    || record.target?.primaryRemote !== context.primaryRemote) throw mutationConflict();
  const expected = context.target;
  for (const [key, value] of Object.entries(expected.project)) {
    if (isProjectKey(key) && record.target?.project?.[key] !== value) throw mutationConflict();
  }
  for (const key of ['number', 'head', 'base', 'headSha'] as const) {
    if (Object.hasOwn(expected, key) && record.target?.[key] !== expected[key]) throw mutationConflict();
  }
};

const changeRequestReceipt = (record: MutationRecord, replayed: boolean, providerAccountId: string) => {
  const receipt = mutationReceipt(record, replayed, providerAccountId);
  if (receipt.target.number !== undefined || !receipt.result || !isSafeInteger(receipt.result.number)) return receipt;
  const { number, ...result } = receipt.result;
  return { ...receipt, target: { ...receipt.target, number }, result };
};

export interface ProviderMutationExecutionOptions {
  id: string;
  label: string;
  validateMutationContext: ((input: SourceControlJson) => Promise<ProviderMutationContext>) | undefined;
  mutationExecutor: MutationExecutor | undefined;
  sessionFor: SessionResolver;
  invalidateMutationStatus: (context: ProviderMutationContext) => void;
  onMutationStarting: (notice: { context: ProviderMutationContext; kind: string; input: RegisteredMutationInput; target: ResolvedMutation['target'] }) => (() => void) | null | undefined;
  onMutationSucceeded: (notice: { context: ProviderMutationContext; kind: string; input: RegisteredMutationInput; record: MutationRecord; replayed: boolean }) => void | Promise<void>;
}

export const executeProviderMutation = async (
  impl: RegisteredProvider,
  mutations: RegisteredMutations,
  route: string,
  body: SourceControlJson,
  options: ProviderMutationExecutionOptions,
) => {
  const { id, label, validateMutationContext, mutationExecutor, sessionFor, onMutationStarting, onMutationSucceeded } = options;
  if (!(validateMutationContext instanceof Function)
    || !(mutationExecutor?.read instanceof Function)
    || !(mutationExecutor?.execute instanceof Function)) {
    throw Object.assign(new Error('Canonical source control mutations are unavailable'), {
      code: 'SOURCE_CONTROL_MUTATIONS_UNAVAILABLE', status: 501,
    });
  }
  const context = await validateMutationContext(body);
  assertMutationContextObject(body);
  const actor = { provider: id, instance: context.instance, accountId: context.accountId };
  const session = await sessionFor(impl, context.instance, context.accountId);
  if (session.accountId !== context.accountId
    || !isSafeInteger(session.credentialRevision) || session.credentialRevision < 1
    || !isProviderUserId(id, context.instance, session.providerUserId)) {
    throw Object.assign(new Error(`${label} account is unavailable`), {
      code: 'SOURCE_CONTROL_ACCOUNT_UNAVAILABLE', status: 401,
    });
  }
  const credential = { accountId: session.accountId, credentialRevision: session.credentialRevision };
  const existing = await mutationExecutor.read(context.idempotencyKey);
  const prepared = mutations.prepare({ route, input: body, context, actor, credential });
  const { kind, input } = prepared;
  const record = (target: ResolvedMutation['target']) => ({ key: context.idempotencyKey, inputDigest: prepared.digest(target), kind, actor, target });
  const classifyError = mutations.classifyError ?? classifyMutationError;
  let execution;
  const started: StartedMutation = { settle: null };
  const starting = (target: ResolvedMutation['target']) => {
    try { started.settle = onMutationStarting({ context, kind, input, target }) ?? null; }
    catch { started.settle = null; }
  };
  try {
    if (existing) {
      starting(existing.target);
      requireReplayMatch(existing, kind, actor, context);
      let replayResolution: ResolvedMutation | undefined;
      const resolveReplay = async () => {
        replayResolution ??= await mutations.resolveTarget({ session, context, kind, input, replayOf: existing });
        return replayResolution;
      };
      execution = await mutationExecutor.execute({
        record: record(existing.target),
        providerAccountId: session.providerUserId,
        perform: () => { throw mutationConflict(); },
        reconcile: async () => mutations.reconcile({ session, route, kind, input, resolved: await resolveReplay() }),
        classifyError,
      });
    } else {
      const resolved = await mutations.resolveTarget({ session, context, kind, input });
      starting(resolved.target);
      execution = await mutationExecutor.execute({
        record: record(resolved.target),
        providerAccountId: session.providerUserId,
        perform: () => mutations.perform({ session, route, kind, input, resolved }),
        reconcile: () => mutations.reconcile({ session, route, kind, input, resolved }),
        classifyError,
      });
    }
    options.invalidateMutationStatus(context);
    try { await onMutationSucceeded({ context, kind, input, record: execution.record, replayed: execution.replayed }); }
    catch (error) {
      console.warn('[source-control] post-mutation follow failed:', operationError(error)?.code ?? 'FOLLOW_FAILED');
    }
  } finally {
    started.settle?.();
  }
  if (mutations.afterSuccess instanceof Function) {
    try { await mutations.afterSuccess({ session, target: execution.record.target }); }
    catch { void 0; }
  }
  return changeRequestReceipt(execution.record, execution.replayed, session.providerUserId);
};

export interface ProviderMutationErrorOptions {
  label: string;
  invalidateRefusedAccount: (res: Response, impl: RegisteredProvider, cause: unknown) => Promise<Response | null>;
  sendResourceError: (res: Response, impl: RegisteredProvider, cause: unknown) => Promise<Response>;
  sendSourceControlFailure: (res: Response, cause: unknown, fallbackStatus: number) => Response;
}

export const sendProviderMutationError = async (
  res: Response,
  impl: RegisteredProvider | undefined,
  cause: unknown,
  options: ProviderMutationErrorOptions,
): Promise<Response> => {
  if (impl?.mutations?.presentError instanceof Function) {
    const lockFailure = await options.invalidateRefusedAccount(res, impl, cause);
    if (lockFailure) return lockFailure;
    const { status, body } = impl.mutations.presentError(cause);
    const fields = presentedErrorBody(body) ?? {};
    const httpStatus = isInteger(status) && status >= 400 && status <= 599 ? status : 500;
    if (httpStatus >= 500 && fields.error) logFailureCause(cause);
    return problem(res, httpStatus, problemCodeForStatus(httpStatus), errorDetail(fields.error, '', httpStatus), {
      title: problemTitle(httpStatus),
      details: reasonDetails(fields.code, failureExtras({ current: fields.current })),
    });
  }
  const failure = operationError(cause);
  if (hasCodePrefix(failure, 'SOURCE_CONTROL_') || hasCodePrefix(failure, 'INVALID_SOURCE_CONTROL_')) {
    return options.sendSourceControlFailure(res, cause, 409);
  }
  if (!impl) return sendFailureProblem(res, cause, 500, `${options.label} resource request failed`);
  return options.sendResourceError(res, impl, cause);
};
