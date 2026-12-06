import { describe, expect, test } from 'bun:test';

import { applyPlural, formatAgentStatus } from './agentStatus';
import type { I18nKey, I18nParams } from '@/lib/i18n';

const dictionary = new Map(Object.entries({
  'chat.agentStatus.retry.in': '将在{time}后重试',
  'chat.agentStatus.working': '正在工作',
  'chat.agentStatus.usingTool': '正在使用{name}',
  'chat.statusRow.modelStatus': '{model} {status}',
}));
const t = (key: I18nKey, params?: I18nParams): string => {
  const template = dictionary.get(key) ?? key;
  return params ? template.replace(/\{(\w+)\}/g, (match, name: string) => String(params[name] ?? match)) : template;
};

describe('applyPlural', () => {
  test('picks the locale\'s plural category and writes the number', () => {
    const template = '{count, plural, one {one file: #} other {# files}}';
    expect(applyPlural(template, 1, 'en')).toBe('one file: 1');
    expect(applyPlural(template, 2, 'en')).toBe('2 files');
    expect(applyPlural(template, 1, 'zh-CN')).toBe('1 files');
    expect(applyPlural(template, 2, 'zh-CN')).toBe('2 files');
  });

  test('an exact case wins, and other covers a missing category', () => {
    expect(applyPlural('{count, plural, =2 {both} other {# of them}}', 2, 'en')).toBe('both');
    expect(applyPlural('{count, plural, other {# files}}', 3, 'en')).toBe('3 files');
  });

  test('the number uses the locale\'s digits', () => {
    expect(applyPlural('{count, plural, other {#}}', 3, 'zh-CN')).toBe(new Intl.NumberFormat('zh-CN').format(3));
  });
});

describe('formatAgentStatus', () => {
  test('follows the model through the locale\'s template', () => {
    expect(formatAgentStatus(t, 'zh-CN', { key: 'chat.agentStatus.working' }, 'Opus 5.5')).toBe('Opus 5.5 正在工作');
  });

  test('stands alone without a model', () => {
    expect(formatAgentStatus(t, 'zh-CN', { key: 'chat.agentStatus.working' }, null)).toBe('正在工作');
    expect(formatAgentStatus(t, 'en', { key: 'chat.agentStatus.working', text: 'working' }, null)).toBe('Working');
    expect(formatAgentStatus(t, 'zh-CN', { key: 'chat.agentStatus.retry.in', text: '将在{time}后重试' }, '  ')).toBe('将在{time}后重试');
  });

  test('a call\'s own text stands in for the dictionary phrase', () => {
    expect(formatAgentStatus(t, 'zh-CN', { key: 'chat.agentStatus.usingTool', name: 'Read', text: 'Checking the parser' }, 'Opus 5.5'))
      .toBe('Opus 5.5 Checking the parser');
    expect(formatAgentStatus(t, 'zh-CN', { key: 'chat.agentStatus.usingTool', name: 'Read' }, 'Opus 5.5'))
      .toBe('Opus 5.5 正在使用Read');
  });

  test('names the tool it does not know', () => {
    expect(formatAgentStatus(t, 'zh-CN', { key: 'chat.agentStatus.usingTool', name: 'jev route' })).toBe('正在使用jev route');
    expect(formatAgentStatus(t, 'zh-CN', { key: 'chat.agentStatus.usingTool', name: "cash$&tool $$ $' $`" })).toBe("正在使用cash$&tool $$ $' $`");
  });
});
