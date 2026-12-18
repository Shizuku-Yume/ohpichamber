import { settingsLayoutI18n } from './settings-layout.i18n';
import { mobileAppSettingsI18n } from './mobile-app-settings.i18n';
import { firstPartyIntegrationsI18n } from './first-party-integrations.i18n';
import { commonSettings } from './zh-CN.settings.common';
import { generalSettings } from './zh-CN.settings.general';
import { appearanceSettings } from './zh-CN.settings.appearance';
import { shortcutsSettings } from './zh-CN.settings.shortcuts';
import { projectsSettings } from './zh-CN.settings.projects';
import { sourceControlSettings } from './zh-CN.settings.source-control';
import { networkSettings } from './zh-CN.settings.network';
import { remoteInstancesSettings } from './zh-CN.settings.remote-instances';
import { providersSettings } from './zh-CN.settings.providers';
import { agentsSettings } from './zh-CN.settings.agents';
import { promptsSettings } from './zh-CN.settings.prompts';
import { skillsSettings } from './zh-CN.settings.skills';
import { integrationsSettings } from './zh-CN.settings.integrations';
import { notificationsSettings } from './zh-CN.settings.notifications';
import { voiceSettings } from './zh-CN.settings.voice';

export const settingsDict = {
  ...commonSettings,
  ...generalSettings,
  ...appearanceSettings,
  ...shortcutsSettings,
  ...projectsSettings,
  ...sourceControlSettings,
  ...networkSettings,
  ...remoteInstancesSettings,
  ...providersSettings,
  ...agentsSettings,
  ...promptsSettings,
  ...skillsSettings,
  ...integrationsSettings,
  ...notificationsSettings,
  ...voiceSettings,
  ...firstPartyIntegrationsI18n['zh-CN'],
  ...settingsLayoutI18n['zh-CN'],
  ...mobileAppSettingsI18n['zh-CN'],
} as const;
