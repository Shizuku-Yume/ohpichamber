/**
 * Hints that send the user to the setting that unblocks what they tried to do
 * (Small Model, Git identity, network access, Auto's
 * classification provider). Merged into each locale's main dictionary.
 */
export const settingsHintsI18n = {
  en: {
    'chat.auto.toast.unavailable.title': 'Auto is unavailable',
    'chat.auto.toast.unavailable.description': 'No classification provider answers, so the chat switched to another model.',
    'chat.auto.toast.unavailable.action': 'Open settings',
    'smallModel.toast.unavailable.action': 'Open settings',
    'settings.skills.catalog.add.toast.privateRepoNoIdentity': 'This repository is private. Add a Git identity that can access it, then scan again.',
    'settings.skills.catalog.add.toast.setUpIdentity': 'Set up identity',
    'settings.skills.catalog.shared.auth.identitiesHint': 'Configure identities in Settings → Git → Identities.',
    'settings.remoteInstances.clientAuth.addDevice.transport.lanNeedsDesktopAccess': 'Set a Desktop UI password and allow other devices on your local network to open this app.',
    'settings.remoteInstances.clientAuth.addDevice.transport.openNetworkSettings': 'Open network settings',
  },
  'zh-CN': {
    'chat.auto.toast.unavailable.title': 'Auto 不可用',
    'chat.auto.toast.unavailable.description': '没有分类提供商响应，聊天已切换到其他模型。',
    'chat.auto.toast.unavailable.action': '打开设置',
    'smallModel.toast.unavailable.action': '打开设置',
    'settings.skills.catalog.add.toast.privateRepoNoIdentity': '这是私有仓库。请添加一个有访问权限的 Git 身份，然后重新扫描。',
    'settings.skills.catalog.add.toast.setUpIdentity': '设置身份',
    'settings.skills.catalog.shared.auth.identitiesHint': '在 设置 → Git → 身份 中配置身份。',
    'settings.remoteInstances.clientAuth.addDevice.transport.lanNeedsDesktopAccess': '设置桌面 UI 密码，并允许本地网络中的其他设备打开此应用。',
    'settings.remoteInstances.clientAuth.addDevice.transport.openNetworkSettings': '打开网络设置',
  },
} as const;
