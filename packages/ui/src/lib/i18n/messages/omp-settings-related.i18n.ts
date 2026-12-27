export const ompRelatedI18n = {
  'en': {
    usageNative: {
      'settings.usage.native.limitReached': "Quota limit reached",
      'settings.usage.native.title': "OMP account usage",
      'settings.usage.native.description': "Quota reports from OMP. The provider panels below also control what appears in work status.",
      'settings.usage.native.account': "{provider} account {number}",
      'settings.usage.native.resetCredits': "Available reset credits: {count}",
    },
    agentAndExtensionSettings: {
      'settings.agents.page.spawns.label': "Allowed subagents",
      'settings.agents.page.spawns.info': "Enter comma-separated agent names or * to allow all.",
      'settings.extensions.status.shadowed': "Shadowed",
      'settings.plugins.apply.nextSession': "Plugin changes take effect when a new session starts.",
    },
    rendererAndPage: {
      'markdownRenderer.svg.invalid': 'Invalid or disallowed SVG figure',
      'markdownRenderer.table.chartAria': 'Auto chart from table',
      'markdownRenderer.table.chartTitle': 'Chart',
      'settings.page.omp.title': 'OMP',
      'settings.page.omp.description': 'Agent behaviour shared with OMP\'s config.yml. Changes apply to new sessions.',
    },
    voiceAndProviderSettings: {
      'settings.voice.page.section.agentSpeech': "Agent speech",
      'settings.voice.page.section.agentSpeechInfo': "How the agent's own speech tool sounds. This is separate from reading messages aloud in the browser.",
      'settings.providers.page.section.options': "Provider options",
      'settings.providers.page.section.optionsInfo': "Options OMP applies when it talks to this provider.",
    },
  },
  'zh-CN': {
    usageNative: {
      'settings.usage.native.limitReached': "已达额度上限",
      'settings.usage.native.title': "OMP 账户用量",
      'settings.usage.native.description': "由 OMP 提供的额度报告。下方的供应商面板还可设置工作状态中显示的内容。",
      'settings.usage.native.account': "{provider} 账户 {number}",
      'settings.usage.native.resetCredits': "可用重置额度：{count}",
    },
    agentAndExtensionSettings: {
      'settings.agents.page.spawns.label': "允许的子代理",
      'settings.agents.page.spawns.info': "输入以逗号分隔的代理名称，或用 * 允许所有子代理。",
      'settings.extensions.status.shadowed': "被其他条目覆盖",
      'settings.plugins.apply.nextSession': "插件改动会在新会话开始时生效。",
    },
    rendererAndPage: {
      'markdownRenderer.svg.invalid': '无效或不允许的 SVG 图形',
      'markdownRenderer.table.chartAria': '由表格自动生成的图表',
      'markdownRenderer.table.chartTitle': '图表',
      'settings.page.omp.title': 'OMP',
      'settings.page.omp.description': '与 OMP 的 config.yml 共享的智能体行为。更改对新会话生效。',
    },
    voiceAndProviderSettings: {
      'settings.voice.page.section.agentSpeech': "智能体语音",
      'settings.voice.page.section.agentSpeechInfo': "控制智能体自身语音工具生成音频的发声方式。此设置与浏览器朗读消息相互独立。",
      'settings.providers.page.section.options': "提供商选项",
      'settings.providers.page.section.optionsInfo': "OMP 与此提供商通信时应用的选项。",
    },
  },
} as const;
