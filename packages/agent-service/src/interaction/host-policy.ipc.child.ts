import { HostApprovalPolicies } from './host-policy.ts';

const policies = new HostApprovalPolicies();

const run = async (): Promise<void> => {
  const mode = await policies.mode({ sessionId: 'session-1', directory: '/repo' });
  if (mode !== 'auto') throw new Error(`unexpected mode ${mode}`);
};

process.send?.({ type: 'ready' });
run()
  .then(() => { policies.close(); process.exit(0); })
  .catch(() => { policies.close(); process.exit(1); });
