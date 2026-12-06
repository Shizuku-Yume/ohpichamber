/** Built-in integration settings strings (source-control providers, trackers, first-party extensions) — merged into each locale's settings dictionary. */
export const firstPartyIntegrationsI18n = {
  en: {
    'settings.sourceControl.provider.description.pullRequest': 'Connect a {provider} account for pull requests and issues.',
    'settings.sourceControl.provider.description.mergeRequest': 'Connect a {provider} account for merge requests, issues, and CI.',
    'settings.sourceControl.provider.description.change': 'Connect a {provider} account for changes and code review.',
    'settings.integrations.firstParty.title': 'Built-in integrations',
    'settings.integrations.browse.label': 'Browse integrations',
    'settings.integrations.browse.hint': 'Catalog of MCP servers, plugins, skills and extensions',
    'settings.integrations.firstParty.info': 'Accounts for services and built-in extensions shipped with OhPiChamber. Credentials stay on the selected instance.',
  },
  'zh-CN': {
    'settings.sourceControl.provider.description.pullRequest': '连接 {provider} 账号以处理拉取请求和议题。',
    'settings.sourceControl.provider.description.mergeRequest': '连接 {provider} 账号以使用合并请求、议题和 CI。',
    'settings.sourceControl.provider.description.change': '连接 {provider} 账号以使用变更和代码评审。',
    'settings.integrations.firstParty.title': '内置集成',
    'settings.integrations.browse.label': '浏览集成',
    'settings.integrations.browse.hint': 'MCP 服务器、插件、技能和扩展的目录',
    'settings.integrations.firstParty.info': 'OhPiChamber 自带服务和内置扩展的账户。凭据保存在所选实例上。',
  },
} as const;
