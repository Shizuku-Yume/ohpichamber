/** The Mobile app section of Settings > General in the native phone app, merged into each locale's settings dictionary. */
export const mobileAppSettingsI18n = {
  en: {
    'settings.layout.general.mobileApp.title': 'Mobile app',
    'settings.mobileApp.keepScreenAwake.label': 'Keep screen awake',
    'settings.mobileApp.keepScreenAwake.info': '"While working" keeps the screen on while the open session or one of its subagents runs. Applies on this device only.',
    'settings.mobileApp.keepScreenAwake.option.off': 'Off',
    'settings.mobileApp.keepScreenAwake.option.working': 'While working',
    'settings.mobileApp.keepScreenAwake.option.always': 'Always',
  },
  'zh-CN': {
    'settings.layout.general.mobileApp.title': '移动应用',
    'settings.mobileApp.keepScreenAwake.label': '保持屏幕常亮',
    'settings.mobileApp.keepScreenAwake.info': '选择"工作时"后，打开的会话或其子智能体运行期间屏幕保持常亮。仅在此设备上生效。',
    'settings.mobileApp.keepScreenAwake.option.off': '关闭',
    'settings.mobileApp.keepScreenAwake.option.working': '工作时',
    'settings.mobileApp.keepScreenAwake.option.always': '始终',
  },
} as const;
