import { describe, expect, test } from 'bun:test';
import {
  HOST_TOOLS,
  HOST_TOOL_NAMES,
  resolveAgentToolActions,
  resolveHostToolEnablement,
} from './host-tools.ts';

describe('HOST_TOOLS table', () => {
  test('declares every worker host tool exactly once with a settings key and default', () => {
    expect(HOST_TOOL_NAMES).toEqual([
      'ohpichamber',
      'web',
      'ohpichamber_knowledge',
      'notify',
      'ohpichamber_usage',
      'ohpichamber_actions',
      'ohpichamber_render',
      'ohpichamber_secret',
      'ohpichamber_workflow',
    ]);
    for (const tool of HOST_TOOLS) {
      expect(tool.settingsKey.startsWith('agent')).toBe(true);
      expect([true, false]).toContain(tool.defaultEnabled);
      expect(tool.actions.length).toBeGreaterThan(0);
      expect(tool.description.length).toBeGreaterThan(0);
    }
  });

  test('drifted server actions are agent-exposed: terminal, browser close/select/upload, models.search, session.moveToWorktree', () => {
    const ohpichamber = HOST_TOOLS.find((tool) => tool.toolName === 'ohpichamber');
    const web = HOST_TOOLS.find((tool) => tool.toolName === 'web');
    expect(ohpichamber?.actions.map(({ action }) => action)).toContain('terminal.list');
    expect(ohpichamber?.actions.map(({ action }) => action)).toContain('terminal.read');
    expect(ohpichamber?.actions.map(({ action }) => action)).toContain('models.search');
    expect(ohpichamber?.actions.map(({ action }) => action)).toContain('session.moveToWorktree');
    expect(resolveAgentToolActions('ohpichamber')).toEqual(expect.arrayContaining(['folder.list', 'folder.create', 'folder.move']));
    expect(resolveAgentToolActions('ohpichamber_actions')).not.toContain('folder.move');
    expect(web?.actions.map(({ action }) => action)).toEqual(expect.arrayContaining(['browser.select', 'browser.upload', 'browser.close']));
  });

  test('CLI-only actions are not agent-exposed', () => {
    const exposed = resolveAgentToolActions('ohpichamber');
    expect(exposed).not.toContain('schedule.status');
    expect(exposed).toContain('schedule.list');
  });

  test('the table covers every enablement key exactly once', () => {
    expect([...HOST_TOOL_NAMES].sort()).toEqual(Object.keys(resolveHostToolEnablement(null)).sort());
  });

});

describe('resolveHostToolEnablement', () => {
  test('maps settings keys to tool names with declared polarity', () => {
    expect(resolveHostToolEnablement(null)).toEqual({
      ohpichamber: true,
      web: true,
      ohpichamber_knowledge: true,
      notify: false,
      ohpichamber_usage: false,
      ohpichamber_actions: false,
      ohpichamber_render: true,
      ohpichamber_secret: true,
      ohpichamber_workflow: true,
    });
    expect(resolveHostToolEnablement({
      agentControlToolEnabled: false,
      agentNotifyToolEnabled: true,
      agentUsageToolEnabled: true,
      agentActionsToolEnabled: true,
      agentWebToolEnabled: false,
    })).toEqual({
      ohpichamber: false,
      web: false,
      ohpichamber_knowledge: true,
      notify: true,
      ohpichamber_usage: true,
      ohpichamber_actions: true,
      ohpichamber_render: true,
      ohpichamber_secret: true,
      ohpichamber_workflow: true,
    });
  });

  test('a workflow availability gate closes only the workflow tool', () => {
    const resolved = resolveHostToolEnablement({}, { workflowAvailable: false });
    expect(resolved.ohpichamber_workflow).toBe(false);
    expect(resolved.ohpichamber).toBe(true);
    expect(resolveHostToolEnablement({}, { workflowAvailable: true }).ohpichamber_workflow).toBe(true);
  });

  test('malformed values fall back to the declared default per key', () => {
    const resolved = resolveHostToolEnablement({ agentControlToolEnabled: 'yes', agentNotifyToolEnabled: 1 });
    expect(resolved.ohpichamber).toBe(true);
    expect(resolved.notify).toBe(false);
  });

  test('non-boolean entries never flip a resolved boolean off the default polarity', () => {
    const resolved = resolveHostToolEnablement({ agentControlToolEnabled: true, agentNotifyToolEnabled: false });
    expect(resolved.ohpichamber).toBe(true);
    expect(resolved.notify).toBe(false);
  });
});
