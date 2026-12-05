import type { Completion } from './network-execution-contracts.js';
import type { CheckoutHydration } from './service-contracts.js';

const publicError = <Code, Message>(code: Code, message: Message) => ({ code, message });

export const hydrationTerminalCompletion = (hydration: CheckoutHydration): Completion => {
  if (hydration.status === 'cancelled') {
    const timedOut = [...hydration.submodules, ...hydration.lfs]
      .some((entry) => entry.error?.code === 'TIMEOUT');
    return {
      state: 'cancelled',
      error: publicError(timedOut ? 'TIMEOUT' : 'CANCELLED', timedOut ? 'Checkout hydration timed out' : 'Checkout hydration was cancelled'),
      hydration,
    };
  }
  if (hydration.status === 'client-missing') {
    return { state: 'failed', error: publicError('GIT_LFS_CLIENT_MISSING', 'Git LFS is required for this checkout; install git-lfs and retry'), hydration };
  }
  if (hydration.status === 'authorization-required') {
    return { state: 'failed', error: publicError('AUTHENTICATION_REQUIRED', 'Checkout hydration requires an explicit endpoint grant'), hydration };
  }
  if (hydration.status === 'invalid') {
    const tooLarge = [...hydration.submodules, ...hydration.lfs].find((entry) => entry.error?.code === 'CHECKOUT_TOO_LARGE');
    return { state: 'failed', error: tooLarge?.error ?? publicError('INVALID_REQUEST', 'Checkout hydration configuration is invalid'), hydration };
  }
  const parts = [...hydration.submodules, ...hydration.lfs];
  const stale = parts.find((entry) => entry.error?.code === 'STALE_BINDING');
  if (stale?.error) return { state: 'conflicted', error: stale.error, hydration };
  const unsupported = parts.find((entry) => entry.error?.code === 'RUNTIME_UNSUPPORTED');
  return { state: 'failed', error: unsupported?.error ?? publicError('TRANSPORT_FAILED', 'Checkout hydration failed'), hydration };
};
