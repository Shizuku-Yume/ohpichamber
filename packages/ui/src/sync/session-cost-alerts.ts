import type { Message, RuntimeSession, Subagent } from '@ohpichamber/agent-contract';
import { toast } from '@/components/ui';
import { formatMessage, useI18nStore } from '@/lib/i18n';
import { subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import { readSessionCostSettings } from '@/stores/useSessionCostSettingsStore';
import { resolveGlobalSessionDirectory } from '@/stores/globalSessionStructure';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSubagentsStore } from '@/stores/useSubagentsStore';
import { computeSubtreeCost, formatCost, type SessionCostTree } from '@/components/chat/work-status/subagentCost';
import {
  sessionCostLevel,
  sessionCostLevelRank,
  type SessionCostLevel,
  type SessionCostThresholds,
} from '@/components/chat/work-status/sessionCostLevel';
import { readSessionCostTree } from './session-cost-tree';
import { openSessionFromToast } from './session-navigation';
import { getSyncMessageSlices, getSyncSessionSlices } from './sync-refs';

type SessionCostCrossing = { rootId: string; level: SessionCostLevel; threshold: number };

const ANNOUNCED_AMOUNTS_MAX = 200;

const announcedAmounts = new Map<string, number>();

const pruneAnnouncedAmounts = (): void => {
  const entityById = useGlobalSessionsStore.getState().entityById;
  for (const rootId of announcedAmounts.keys()) {
    if (!entityById.has(rootId)) announcedAmounts.delete(rootId);
  }
  while (announcedAmounts.size > ANNOUNCED_AMOUNTS_MAX) {
    const oldest = announcedAmounts.keys().next();
    if (oldest.done) break;
    announcedAmounts.delete(oldest.value);
  }
};

subscribeRuntimeEndpointWillChange(() => announcedAmounts.clear());

export const resetAnnouncedSessionCostsForTests = (): void => {
  announcedAmounts.clear();
};

export const announcedSessionCostCountForTests = (): number => announcedAmounts.size;

const resolveRootSessionId = (
  sessionId: string,
  snapshotSession?: Pick<RuntimeSession, 'rootSessionId' | 'parentSessionId'>,
): string => {
  if (snapshotSession?.rootSessionId) return snapshotSession.rootSessionId;
  const entityById = useGlobalSessionsStore.getState().entityById;
  const listed = entityById.get(sessionId);
  if (listed?.rootSessionId) return listed.rootSessionId;

  const visited = new Set<string>();
  let current = sessionId;
  while (!visited.has(current)) {
    visited.add(current);
    const parentId = entityById.get(current)?.parentSessionId;
    if (!parentId) break;
    current = parentId;
  }
  return current;
};

const evaluateSessionCostCrossing = (
  rootId: string,
  treeBefore: SessionCostTree,
  treeAfter: SessionCostTree,
  thresholds: SessionCostThresholds,
  announcedAmountByRoot: ReadonlyMap<string, number>,
): SessionCostCrossing | null => {
  const costAfter = computeSubtreeCost(rootId, treeAfter);
  if (costAfter === null) return null;
  const costBefore = computeSubtreeCost(rootId, treeBefore) ?? 0;
  if (costAfter <= costBefore) return null;

  const level = sessionCostLevel(costAfter, thresholds);
  if (!level) return null;
  const levelBefore = sessionCostLevel(costBefore, thresholds);
  if (sessionCostLevelRank(level) <= sessionCostLevelRank(levelBefore)) return null;

  const threshold = thresholds[level];
  if ((announcedAmountByRoot.get(rootId) ?? 0) >= threshold) return null;
  return { rootId, level, threshold };
};

type LiveSessionCostChange = {
  sessionId: string;
  directory: string;
  messagesBefore: readonly Message[] | undefined;
  messagesAfter: readonly Message[] | undefined;
  subagentsBefore: readonly Subagent[] | undefined;
  subagentsAfter: readonly Subagent[] | undefined;
  snapshotSession?: Pick<RuntimeSession, 'rootSessionId' | 'parentSessionId'>;
};

export const noteLiveSessionCostChange = (change: LiveSessionCostChange): void => {
  const settings = readSessionCostSettings();
  if (!settings.sessionCostAlertsEnabled) return;

  const thresholds: SessionCostThresholds = {
    warn: settings.sessionCostWarnThreshold,
    critical: settings.sessionCostCriticalThreshold,
  };
  const globalState = useGlobalSessionsStore.getState();
  const byParent = useSubagentsStore.getState().byParent;
  const sessionSlices = getSyncSessionSlices();
  const messageSlices = getSyncMessageSlices();
  const rootId = resolveRootSessionId(change.sessionId, change.snapshotSession);

  const sharedInput = {
    activeChildrenByParentId: globalState.structure.activeChildrenByParentId,
    isListed: (id: string) => globalState.entityById.has(id),
    sessionSlices,
    messageSlices,
    byParent,
  };
  const treeBefore = readSessionCostTree({
    ...sharedInput,
    overrideMessages: new Map([[change.sessionId, change.messagesBefore]]),
    overrideSubagents: new Map([[change.sessionId, change.subagentsBefore]]),
  });
  const treeAfter = readSessionCostTree({
    ...sharedInput,
    overrideMessages: new Map([[change.sessionId, change.messagesAfter]]),
    overrideSubagents: new Map([[change.sessionId, change.subagentsAfter]]),
  });

  const crossing = evaluateSessionCostCrossing(rootId, treeBefore, treeAfter, thresholds, announcedAmounts);
  if (!crossing) return;

  announcedAmounts.set(rootId, crossing.threshold);
  pruneAnnouncedAmounts();
  const rootSession = globalState.entityById.get(rootId);
  const targetDirectory = (rootSession ? resolveGlobalSessionDirectory(rootSession) : null) ?? change.directory;
  const dictionary = useI18nStore.getState().dictionary;
  const show = crossing.level === 'critical' ? toast.error : toast.warning;
  show(formatMessage(dictionary, 'chat.toast.sessionCost.title', { threshold: formatCost(crossing.threshold) }), {
    id: `session-cost-${rootId}`,
    description: rootSession?.title || undefined,
    action: {
      label: formatMessage(dictionary, 'chat.toast.sessionCost.openSession'),
      onClick: () => openSessionFromToast(rootId, targetDirectory),
    },
  });
};
