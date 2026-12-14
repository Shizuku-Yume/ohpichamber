import React from 'react';
import { JsonObjectSchema, JsonValueSchema, type InstalledPluginEntry, type JsonObject, type PluginScope } from '@ohpichamber/agent-contract';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SETTINGS_SPACE_ROW_CLASS, SettingsStackedField } from '@/components/sections/shared/SettingsSection';
import { AUTOSAVE_SAVED, AUTOSAVE_UNCHANGED, autosaveFailed, useAutosave, type AutosaveResult } from '@/components/sections/shared/SettingsAutosave';
import { useI18n } from '@/lib/i18n';
import { usePluginsStore } from '@/stores/usePluginsStore';
import { problemMessage } from '@/lib/problemMessage';

const parseSettings = (text: string) => {
  try {
    return JsonObjectSchema.safeParse(JSON.parse(text.trim() === '' ? '{}' : text));
  } catch {
    return JsonObjectSchema.safeParse(null);
  }
};

export const PluginSettingsEditor: React.FC<{
  plugin: InstalledPluginEntry; disabled: boolean; scope: PluginScope; values: JsonObject;
}> = ({ plugin, disabled, scope, values }) => {
  const { t } = useI18n();
  const baseline = React.useRef(JSON.stringify(values, null, 2));
  const [text, setText] = React.useState(baseline.current);
  const [secrets, setSecrets] = React.useState(() => new Map<string, string>());

  React.useEffect(() => {
    const next = JSON.stringify(values, null, 2);
    const previousBaseline = baseline.current;
    setText(previous => previous === previousBaseline ? next : previous);
    baseline.current = next;
  }, [values]);

  const parsed = parseSettings(text);
  const secretKeys = parsed.success
    ? plugin.settingDefinitions.filter(setting => setting.secret && Object.hasOwn(parsed.data, setting.key)).map(setting => setting.key)
    : [];
  const invalid = !parsed.success || secretKeys.length > 0;
  const secretDefinitions = scope === 'global' ? plugin.settingDefinitions.filter(setting => setting.secret) : [];
  const hasOverrides = plugin.settingDefinitions.some(setting => setting.overridden);

  const save = async (): Promise<AutosaveResult> => {
    if (!parsed.success) return autosaveFailed(t('settings.plugins.page.field.options.invalidJson'));
    if (secretKeys.length > 0) {
      return autosaveFailed(`${secretKeys.map(key => t('settings.plugins.field.secret', { name: key })).join(', ')}: ${t('settings.plugins.page.field.options.invalidJson')}`);
    }
    if (JSON.stringify(parsed.data, null, 2) === baseline.current && secrets.size === 0) return AUTOSAVE_UNCHANGED;

    const settings = { ...parsed.data };
    for (const [key, value] of secrets) {
      const definition = plugin.settingDefinitions.find(setting => setting.key === key);
      if (!definition || value === '') continue;
      if (definition.type === 'string' || definition.type === 'enum') {
        settings[key] = value;
      } else {
        try {
          settings[key] = JsonValueSchema.parse(JSON.parse(value));
        } catch (error) {
          return autosaveFailed(problemMessage(error, t('settings.plugins.page.field.options.invalidJson')));
        }
      }
    }

    const submitted = text;
    const submittedSecrets = new Map(secrets);
    const result = await usePluginsStore.getState().configurePlugin({ target: plugin.target, settingsScope: scope, settings });
    const updated = result.catalog.plugins.find(entry => entry.id === plugin.id);
    if (!updated) return autosaveFailed(t('settings.plugins.error.operation'));

    const normalized = JSON.stringify(scope === 'global' ? updated.globalSettings : settings, null, 2);
    baseline.current = normalized;
    setText(current => current === submitted ? normalized : current);
    setSecrets(current => {
      const remaining = new Map(current);
      for (const [key, value] of submittedSecrets) {
        if (remaining.get(key) === value) remaining.delete(key);
      }
      return remaining;
    });
    return AUTOSAVE_SAVED;
  };
  const autosave = useAutosave(save);

  return (
    <div onBlurCapture={autosave.onBlurCapture} className={SETTINGS_SPACE_ROW_CLASS}>
      <div className="space-y-1" data-settings-item="plugins.options">
        <Textarea
          id={scope === 'global' ? 'native-plugin-settings' : 'native-plugin-project-settings'}
          value={text}
          onChange={event => setText(event.target.value)}
          rows={12}
          className="w-full font-mono typography-meta min-h-[200px]"
          spellCheck={false}
          aria-label={t(scope === 'global' ? 'settings.plugins.field.globalSettings' : 'settings.plugins.field.projectSettings')}
          aria-invalid={invalid}
          disabled={disabled}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              autosave.requestSave();
            }
          }}
        />
        {invalid ? (
          <p role="alert" className="typography-micro text-[var(--status-error)]">
            {t('settings.plugins.page.field.options.invalidJson')}
          </p>
        ) : null}
      </div>

      {secretDefinitions.map(setting => (
        <SettingsStackedField
          key={setting.key}
          settingsItem="plugins.secret"
          label={t('settings.plugins.field.secret', { name: setting.key })}
          info={setting.description}
          controlClassName="w-full max-w-none"
        >
          <div className="w-full space-y-1">
            <Input
              id={`native-plugin-secret-${setting.key}`}
              type="password"
              autoComplete="new-password"
              value={secrets.get(setting.key) ?? ''}
              aria-label={t('settings.plugins.field.secret', { name: setting.key })}
              disabled={disabled}
              onChange={event => {
                const value = event.target.value;
                setSecrets(current => {
                  const next = new Map(current);
                  if (value === '') next.delete(setting.key);
                  else next.set(setting.key, value);
                  return next;
                });
              }}
            />
            <p className="typography-micro text-muted-foreground">
              {t(setting.globalConfigured ? 'settings.plugins.field.secretConfigured' : 'settings.plugins.field.secretUnconfigured')}
            </p>
          </div>
        </SettingsStackedField>
      ))}

      {hasOverrides && scope === 'global' ? (
        <SettingsStackedField
          settingsItem="plugins.effectiveSettings"
          label={t('settings.plugins.field.effectiveSettings')}
          info={t('settings.plugins.field.projectOverride')}
          controlClassName="w-full max-w-none"
        >
          <Textarea
            id="native-plugin-effective-settings"
            value={JSON.stringify(plugin.settings, null, 2)}
            rows={8}
            className="w-full font-mono typography-meta"
            readOnly
            spellCheck={false}
            aria-label={t('settings.plugins.field.effectiveSettings')}
          />
        </SettingsStackedField>
      ) : null}
    </div>
  );
};
