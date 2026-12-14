import { isString } from '../shared/guards.js';
import type {
  CheckoutActionsPlan, ClonePlan, Completion, ContributorPlan, ExecutionControls, ExecutionPlan, ExistingPlan,
  HydrationPlan, NetworkOperationsOptions, PhaseControls, SyncPlan,
} from './network-execution-contracts.js';

export type NetworkInputs<
  Resolved extends keyof NetworkOperationsOptions,
  Optional extends keyof NetworkOperationsOptions = never,
> = Required<Pick<NetworkOperationsOptions, Resolved>> & {
  [Key in Optional]: NetworkOperationsOptions[Key];
};

export const CLEANUP_TIMEOUT_MS = 5_000;

export const SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

export const occupied = <Value>(value: Value | undefined): Value => {
  if (value === undefined) throw new TypeError('Git execution invariant value is missing');
  return value;
};

type ErrorFields = {
  code?: unknown; message?: unknown; reason?: unknown; status?: unknown;
  cancelled?: unknown; timedOut?: unknown; stderr?: unknown; stdout?: unknown;
  hydrationHandled?: unknown;
};
const hasErrorFields = (value: unknown): value is ErrorFields => value !== null && value !== undefined;
export const errorFields = <Value>(value: Value): ErrorFields => hasErrorFields(value) ? value : {};
export const requiredErrorFields = <Value>(value: Value): ErrorFields => {
  if (!hasErrorFields(value)) throw new TypeError('Git error fields are missing');
  return value;
};

export const knownErrorCode = <Code>(code: Code) => {
  if (!isString(code)) throw new TypeError('Validated Git error code is missing');
  return code;
};

export const rethrow = (error: Error): never => { throw error; };

export const isClonePlan = (plan: ExecutionPlan): plan is ClonePlan => plan.target.operation === 'clone';
export const isSyncPlan = (plan: ExecutionPlan): plan is SyncPlan => plan.target.operation === 'sync';
export const isHydrationPlan = (plan: ExecutionPlan): plan is HydrationPlan => plan.target.operation === 'checkout-hydration';
export const isContributorPlan = (plan: ExecutionPlan): plan is ContributorPlan => plan.target.operation === 'contributor-fetch';
export const isActionsPlan = (plan: ExecutionPlan): plan is CheckoutActionsPlan => plan.target.operation === 'checkout-actions';
const isExistingPlan = (plan: ExecutionPlan): plan is ExistingPlan => !isClonePlan(plan)
  && !isSyncPlan(plan) && !isHydrationPlan(plan) && !isContributorPlan(plan) && !isActionsPlan(plan);
export const existingPlan = (plan: ExecutionPlan) => {
  if (!isExistingPlan(plan)) throw new TypeError('Existing Git execution plan is missing');
  return plan;
};

export const operationError = <Details extends object, Status = number>(code: string, message: string, status: Status | number = 500, details: Details | Record<never, never> = {}) => Object.assign(new Error(message), details, { code, status });
export const publicError = <Code, Message>(code: Code, message: Message) => ({ code, message });
export const terminal = <Code, Message>(state: string, code: Code, message: Message): Completion => ({ state, error: publicError(code, message) });

export const authorityCode = (cause: unknown) => {
  const error = errorFields(cause);
  if (error?.reason === 'needs-attention') return 'AUTHENTICATION_REQUIRED';
  if (error?.code === 'SOURCE_CONTROL_BINDING_STALE') return 'STALE_BINDING';
  if (error?.code === 'UNSUPPORTED_SOURCE_CONTROL_REPOSITORY') return 'STALE_REPOSITORY';
  if (error?.code === 'INVALID_GIT_TRANSPORT_CONTEXT') return 'INVALID_REQUEST';
  return 'REMOTE_CHANGED';
};

export const cancellationResult = (plan: { target: { operation: string } }, controls: ExecutionControls, cause: unknown) => {
  const error = errorFields(cause);
  if ((plan.target.operation === 'push' || plan.target.operation === 'delete-remote-branch')
    && controls.hasTransferStarted()) {
    return terminal('outcome-unknown', 'OUTCOME_UNKNOWN', 'Push was interrupted after it started; the remote outcome is unknown');
  }
  return terminal('cancelled', error?.timedOut ? 'TIMEOUT' : 'CANCELLED', error?.timedOut
    ? 'Git network operation timed out and the process exited'
    : 'Git network operation was cancelled');
};

export const phaseError = (controls: PhaseControls | undefined, deadline: number) => {
  if (controls?.isCancellationRequested()) {
    return operationError('CANCELLED', 'Git network operation was cancelled', 499, { cancelled: true });
  }
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    return operationError('TIMEOUT', 'Git network operation timed out', 408, { timedOut: true });
  }
  return null;
};

export const awaitPhase = <Value>(work: () => Value | PromiseLike<Value>, controls: PhaseControls | undefined, deadline: number): Promise<Value> => {
  const blocked = phaseError(controls, deadline);
  if (blocked) return Promise.reject(blocked);
  const remaining = deadline - Date.now();
  const pending = Promise.resolve().then(work);
  return new Promise<Value>((resolve, reject) => {
    let settled = false;
    let unsubscribe: () => void = () => { };
    const finish = <Result>(callback: (value: Result) => void, value: Result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      callback(value);
    };
    const timer = setTimeout(() => finish(reject,
      operationError('TIMEOUT', 'Git network operation timed out', 408, { timedOut: true })), remaining);
    timer.unref?.();
    unsubscribe = controls?.onCancellationRequested?.(() => finish(reject,
      operationError('CANCELLED', 'Git network operation was cancelled', 499, { cancelled: true }))) ?? unsubscribe;
    pending.then((value) => finish(resolve, value), (error) => finish(reject, error));
  });
};

export const awaitMutation = async <Value>(work: () => Promise<Value>, controls: PhaseControls | undefined, deadline: number, record: (value: Value) => void | Promise<void> = async () => { }) => {
  const blocked = phaseError(controls, deadline);
  if (blocked) throw blocked;
  const value = await work();
  await record(value);
  const interrupted = phaseError(controls, deadline);
  if (interrupted) throw interrupted;
  return value;
};
