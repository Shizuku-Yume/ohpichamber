/** Idle and automatic desktop updates, merged into each locale's main dictionary. */
export const updateIdleI18n = {
  en: {
    'updateDialog.actions.installWhenIdle': 'Install when idle',
    'updateDialog.actions.cancelIdleInstall': 'Cancel',
    'updateDialog.idle.waiting': 'Waiting until nothing is running',
    'updateDialog.idle.countingOne': 'Installing in {seconds} second',
    'updateDialog.idle.counting': 'Installing in {seconds} seconds',
    'updateDialog.idle.reason.install-failed': 'The install did not finish. The download is still here.',
    'settings.ohpichamber.about.field.autoUpdate': 'Automatic updates',
    'settings.ohpichamber.about.field.autoUpdateDescription': 'Download updates in the background and install them when you quit.',
    'settings.ohpichamber.about.toast.autoUpdateNotSaved': 'Could not save automatic updates setting.',
  },
  'zh-CN': {
    'updateDialog.actions.installWhenIdle': '空闲时安装',
    'updateDialog.actions.cancelIdleInstall': '取消',
    'updateDialog.idle.waiting': '等到没有任何东西在运行',
    'updateDialog.idle.countingOne': '{seconds} 秒后安装',
    'updateDialog.idle.counting': '{seconds} 秒后安装',
    'updateDialog.idle.reason.install-failed': '安装没有完成。下载的文件还在。',
    'settings.ohpichamber.about.field.autoUpdate': '自动更新',
    'settings.ohpichamber.about.field.autoUpdateDescription': '在后台下载更新，并在退出时安装。',
    'settings.ohpichamber.about.toast.autoUpdateNotSaved': '无法保存自动更新设置。',
  },
} as const;
