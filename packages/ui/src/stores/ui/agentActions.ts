import type { UIStoreSlice } from './types';

export const createAgentActions: UIStoreSlice<
  | 'setAgentControlToolEnabled'
  | 'setAgentScheduleToolEnabled'
  | 'setAgentWebToolEnabled'
  | 'setMessageSearchEnabled'
  | 'setMessageSearchReasoningEnabled'
  | 'setBrowserProvider'
  | 'setAgentKnowledgeToolEnabled'
  | 'setIsolatedSpacesEnabled'
  | 'setPermissionDefaultMode'
  | 'setAgentNotifyToolEnabled'
  | 'setAgentUsageToolEnabled'
  | 'setAgentTerminalToolEnabled'
  | 'setAgentActionsToolEnabled'
  | 'setAgentScriptWaitsEnabled'
  | 'setAgentRenderToolEnabled'
  | 'setAgentSecretToolEnabled'
  | 'setAgentWorkflowToolEnabled'
  | 'setAgentWorkflowFeatureAvailable'
  | 'setRoutingFeatureAvailable'
  | 'setOverviewFeatureAvailable'
  | 'setProjectContextTab'
  | 'openProjectKnowledgePlan'
  | 'clearProjectKnowledgePlanRequest'
> = (set, get) => ({
  setAgentControlToolEnabled: (value) => {
    set({ agentControlToolEnabled: value });
  },

  setAgentScheduleToolEnabled: (value) => {
    set({ agentScheduleToolEnabled: value });
  },

  setAgentWebToolEnabled: (value) => {
    set({ agentWebToolEnabled: value });
  },

  setMessageSearchEnabled: (value) => {
    set({ messageSearchEnabled: value });
  },

  setMessageSearchReasoningEnabled: (value) => {
    set({ messageSearchReasoningEnabled: value });
  },

  setBrowserProvider: (value) => {
    set({ browserProvider: value });
  },

  setAgentKnowledgeToolEnabled: (value) => {
    set({ agentKnowledgeToolEnabled: value });
  },

  setIsolatedSpacesEnabled: (value) => {
    set({ isolatedSpacesEnabled: value });
  },

  setPermissionDefaultMode: (value) => {
    set({ permissionDefaultMode: value });
  },

  setAgentNotifyToolEnabled: (value) => {
    set({ agentNotifyToolEnabled: value });
  },

  setAgentUsageToolEnabled: (value) => {
    set({ agentUsageToolEnabled: value });
  },

  setAgentTerminalToolEnabled: (value) => {
    set({ agentTerminalToolEnabled: value });
  },

  setAgentActionsToolEnabled: (value) => {
    set({ agentActionsToolEnabled: value });
  },

  setAgentScriptWaitsEnabled: (value) => {
    set({ agentScriptWaitsEnabled: value });
  },

  setAgentRenderToolEnabled: (value) => {
    set({ agentRenderToolEnabled: value });
  },

  setAgentSecretToolEnabled: (value) => {
    set({ agentSecretToolEnabled: value });
  },

  setAgentWorkflowToolEnabled: (value) => {
    set({ agentWorkflowToolEnabled: value });
    if (value) return;
    for (const [directory, panel] of Object.entries(get().contextPanelByDirectory)) {
      const workflowTabIds = panel.tabs.filter((tab) => tab.mode === 'workflows').map((tab) => tab.id);
      if (workflowTabIds.length > 0) get().closeContextPanelTabs(directory, workflowTabIds);
    }
  },

  setAgentWorkflowFeatureAvailable: (value) => {
    set({ agentWorkflowFeatureAvailable: value });
  },

  setRoutingFeatureAvailable: (value) => {
    set({ routingFeatureAvailable: value });
  },

  setOverviewFeatureAvailable: (value) => {
    set(value ? { overviewFeatureAvailable: true } : { overviewFeatureAvailable: false, isOverviewOpen: false });
  },

  setProjectContextTab: (value) => {
    set({ projectContextTab: value });
  },

  openProjectKnowledgePlan: (directory, projectContextId, planId) => {
    set({ projectContextTab: 'plans', projectKnowledgePlanRequest: { projectContextId, planId } });
    get().openContextPanelTab(directory, { mode: 'notes' });
  },

  clearProjectKnowledgePlanRequest: () => {
    set({ projectKnowledgePlanRequest: null });
  },
});
