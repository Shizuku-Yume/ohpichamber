import { parseGitCredentialReference } from './credential-resolver.js';
import { occupied, isSyncPlan, isHydrationPlan, isContributorPlan, isActionsPlan } from './network-execution.js';
import type { AuditPlan, AuditResultInput } from '../source-control/audit-storage.js';
import type {
  AuditPlans, Completion, ExecutionControls, ExecutionPlan, HydrationPlan, NetworkOperationsOptions, SyncPlan,
  TransportPlan,
} from './network-execution-contracts.js';

const isHydrationTransport = (plan: ExecutionPlan | TransportPlan): plan is HydrationPlan => plan.target.operation === 'checkout-hydration';
const isSyncTransport = (plan: ExecutionPlan | TransportPlan): plan is SyncPlan => plan.target.operation === 'sync';

const auditId = (operationId: string) => `git:${operationId}`;
const auditTarget = (plans: AuditPlans): Extract<AuditPlan['target'], { kind: 'git-network' }> => {
  const { target } = plans.publicPlan;
  const remote = (value: AuditPlans['publicPlan']['target']['remote'], role: 'operation' | 'fetch' | 'push') => {
    if (!value) return null;
    const result: Extract<AuditPlan['target'], { kind: 'git-network' }>['remotes'][number] = {
      role,
      name: value.name ?? 'clone-source',
      endpointFingerprint: occupied(value.endpoint?.fingerprint ?? value.fingerprint),
    };
    if (value.sourceRef) result.sourceRef = value.sourceRef;
    if (value.destinationRef) result.destinationRef = value.destinationRef;
    return result;
  };
  if (target.operation === 'checkout-hydration') {
    const auxiliaries = [];
    const seen = new Set();
    for (const transfer of isHydrationPlan(plans.internalPlan) ? plans.internalPlan.plannedTransfers ?? [] : []) {
      const key = `${transfer.kind}\0${transfer.endpoint.fingerprint}`;
      if (seen.has(key)) continue;
      seen.add(key);
      auxiliaries.push({ kind: transfer.kind, endpointFingerprint: transfer.endpoint.fingerprint });
    }
    return { kind: 'git-network', operation: target.operation, remotes: [], auxiliaries };
  }
  const remotes = target.operation === 'sync'
    ? [remote(target.fetch, 'fetch'), remote(target.push, 'push')]
    : [remote(target.remote, 'operation')];
  const value: Extract<AuditPlan['target'], { kind: 'git-network' }> = { kind: 'git-network', operation: target.operation, remotes: remotes.filter((entry) => entry !== null) };
  if (target.operation === 'fetch' && target.fetchScope === 'remote') {
    value.fetchScope = 'remote';
    value.force = occupied(target.force);
  }
  if (target.destination) value.destination = target.destination;
  return value;
};

export const auditTransportPart = (plan: Pick<TransportPlan, 'transportMode' | 'credentialId'>, systemMarker: 'system-credentials' | 'local-checkout-actions' = 'system-credentials'): Extract<AuditPlan['transportReference'], { kind: 'managed' | 'anonymous' | 'system' }> => plan.transportMode === 'managed'
  ? { kind: 'managed', credentialId: occupied(plan.credentialId) }
  : plan.transportMode === 'anonymous' ? { kind: 'anonymous' } : { kind: 'system', marker: systemMarker };

const auditTransportReference = (plans: AuditPlans): AuditPlan['transportReference'] => {
  if (isHydrationPlan(plans.internalPlan)) {
    const entries = (plans.internalPlan.plannedAuxiliaryAuthorities ?? []).map((authority) => ({
      kind: occupied(authority.kind),
      endpointFingerprint: authority.endpointFingerprint,
      transport: auditTransportPart(authority),
    }));
    return entries.length ? { kind: 'auxiliary', entries } : null;
  }
  if (isSyncPlan(plans.internalPlan)) {
    return {
      kind: 'sync',
      fetch: auditTransportPart(plans.internalPlan.fetch),
      push: auditTransportPart(plans.internalPlan.push),
    };
  }
  if (isActionsPlan(plans.internalPlan)) {
    return { kind: 'system', marker: 'local-checkout-actions' };
  }
  return auditTransportPart(plans.internalPlan);
};

export const authoritativeProviderAccountId = (internalPlan: ExecutionPlan | TransportPlan) => {
  if (isHydrationTransport(internalPlan)) return null;
  const managed = isSyncTransport(internalPlan)
    ? [internalPlan.fetch, internalPlan.push].filter((part) => part.transportMode === 'managed')
    : 'transportMode' in internalPlan && internalPlan.transportMode === 'managed' ? [internalPlan] : [];
  if (!managed.length) return null;
  const identities = managed.map((part) => {
    try {
      const reference = parseGitCredentialReference(part.credentialId);
      if (reference.transport !== 'https') return null;
      return reference.providerUserId;
    } catch {
      return null;
    }
  });
  return identities.every(Boolean) && new Set(identities).size === 1 ? identities[0] : null;
};

const auditResult = (snapshot: { state: string; error?: { code: string }; completedSteps?: string[]; stepResults?: { step: string; status: string }[] | undefined }): AuditResultInput => ({
  state: snapshot.state,
  errorCode: snapshot.error?.code ?? null,
  steps: [
    ...(snapshot.completedSteps ?? []),
    ...(snapshot.stepResults ?? []).map((step) => `${step.step}:${step.status}`),
  ],
});

type AuditOptions = {
  operationRegistry: NonNullable<NetworkOperationsOptions['registry']>;
  auditStore: NetworkOperationsOptions['auditStore'];
  execute: (plan: ExecutionPlan, controls: ExecutionControls, deadline: number | undefined) => Promise<Completion>;
};

export function createAuditedOperations({ operationRegistry, auditStore, execute }: AuditOptions) {
  const planAudit = (plans: AuditPlans) => auditStore?.plan({
    id: auditId(plans.publicPlan.operationId),
    initiator: 'user',
    executorKind: 'ohpichamber-server-git',
    runtime: occupied(plans.publicPlan.runtimeIdentity),
    repositoryId: plans.publicPlan.target.repositoryId
      ?? (isActionsPlan(plans.internalPlan) ? plans.internalPlan.auditRepositoryId : undefined)
      ?? (isHydrationPlan(plans.internalPlan) ? plans.internalPlan.repositoryAuthority?.repositoryId : undefined)
      ?? (isContributorPlan(plans.internalPlan) ? plans.internalPlan.sourceAuthority?.repositoryId : undefined)
      ?? null,
    providerAccountId: authoritativeProviderAccountId(plans.internalPlan) ?? null,
    transportReference: auditTransportReference(plans),
    target: auditTarget(plans),
  });

  const registerWithAudit = async (plans: AuditPlans) => {
    const registered = await operationRegistry.register(plans);
    try {
      const auditClaim = await planAudit(plans);
      if (auditClaim?.status === 'existing') {
        throw Object.assign(new Error('Source control audit record already exists'), {
          code: 'SOURCE_CONTROL_AUDIT_CONFLICT',
        });
      }
      return registered;
    } catch (error) {
      await operationRegistry.cancel(plans.publicPlan.operationId);
      throw error;
    }
  };

  const auditedStarts = new Map();
  const auditedExecutions = new Map();
  const executeOperation = (operationId: string, deadline?: number) => {
    const startRegistry = () => operationRegistry.start(
      operationId, (operationPlan: ExecutionPlan, controls: ExecutionControls) => execute(operationPlan, controls, deadline),
    );
    if (!auditStore) return startRegistry();
    const active = auditedExecutions.get(operationId);
    if (active) return active;
    const started = Promise.resolve(operationRegistry.get(operationId)).then((snapshot) => {
      if (snapshot.state !== 'planned') return { execution: startRegistry() };
      return auditStore.start(auditId(operationId)).then(() => ({ execution: startRegistry() }));
    });
    auditedStarts.set(operationId, started);
    const operation = started
      .then(({ execution }) => execution)
      .then(async (result) => {
        await auditStore.finish(auditId(operationId), auditResult(result));
        return result;
      });
    auditedExecutions.set(operationId, operation);
    operation.finally(() => {
      if (auditedExecutions.get(operationId) === operation) auditedExecutions.delete(operationId);
      if (auditedStarts.get(operationId) === started) auditedStarts.delete(operationId);
    }).catch(() => { });
    return operation;
  };

  return {
    registerWithAudit,
    executeOperation,
    cancel(operationId: string) {
      if (!auditStore) return operationRegistry.cancel(operationId);
      return (async () => {
        const pendingStart = auditedStarts.get(operationId);
        if (pendingStart) await pendingStart;
        const result = await operationRegistry.cancel(operationId);
        if (!['planned', 'running'].includes(result.state)) {
          await auditStore.finish(auditId(operationId), auditResult(result));
        }
        return result;
      })();
    },
  };
}
