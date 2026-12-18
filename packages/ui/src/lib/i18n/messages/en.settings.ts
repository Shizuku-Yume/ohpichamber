import { settingsLayoutI18n } from './settings-layout.i18n';
import { mobileAppSettingsI18n } from './mobile-app-settings.i18n';
import { firstPartyIntegrationsI18n } from './first-party-integrations.i18n';
import { commonSettings } from './en.settings.common';
import { generalSettings } from './en.settings.general';
import { appearanceSettings } from './en.settings.appearance';
import { shortcutsSettings } from './en.settings.shortcuts';
import { projectsSettings } from './en.settings.projects';
import { sourceControlSettings } from './en.settings.source-control';
import { networkSettings } from './en.settings.network';
import { remoteInstancesSettings } from './en.settings.remote-instances';
import { providersSettings } from './en.settings.providers';
import { agentsSettings } from './en.settings.agents';
import { promptsSettings } from './en.settings.prompts';
import { skillsSettings } from './en.settings.skills';
import { integrationsSettings } from './en.settings.integrations';
import { notificationsSettings } from './en.settings.notifications';
import { voiceSettings } from './en.settings.voice';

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
  ...firstPartyIntegrationsI18n.en,
  ...settingsLayoutI18n.en,
  ...mobileAppSettingsI18n.en,
} as const;
