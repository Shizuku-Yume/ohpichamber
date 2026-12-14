import React from 'react';
import type { LocalExtensionEntry } from '@ohpichamber/agent-contract';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Icon } from '@/components/icon/Icon';
import { SETTINGS_SPACE_ROW_CLASS } from '@/components/sections/shared/SettingsSection';
import { AUTOSAVE_SAVED, AUTOSAVE_UNCHANGED, useAutosave } from '@/components/sections/shared/SettingsAutosave';
import { useI18n } from '@/lib/i18n';
import { usePluginsStore } from '@/stores/usePluginsStore';

export const LocalExtensionEditor: React.FC<{ extension: LocalExtensionEntry; revision: string; disabled: boolean }> = ({ extension, revision, disabled }) => {
  const { t } = useI18n();
  const baseline = React.useRef<string | null>(null);
  const [content, setContent] = React.useState('');
  const [state, setState] = React.useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    setState('loading');
    void usePluginsStore.getState().readLocalExtension(extension.extensionId).then(source => {
      if (cancelled) return;
      const previousBaseline = baseline.current;
      setContent(previous => previousBaseline === null || previous === previousBaseline ? source.content : previous);
      baseline.current = source.content;
      setState('ready');
    }).catch(() => {
      if (!cancelled) setState('failed');
    });
    return () => { cancelled = true; };
  }, [extension.extensionId, revision, attempt]);

  const autosave = useAutosave(async () => {
    if (state !== 'ready' || baseline.current === null || content === baseline.current) return AUTOSAVE_UNCHANGED;
    const submitted = content;
    await usePluginsStore.getState().writeLocalExtension(extension.extensionId, submitted);
    baseline.current = submitted;
    return AUTOSAVE_SAVED;
  });

  return (
    <div className={SETTINGS_SPACE_ROW_CLASS} onBlurCapture={autosave.onBlurCapture}>
      {state === 'loading' ? (
        <p role="status" className="flex items-center gap-2 typography-meta text-muted-foreground">
          <Icon name="loader-4" className="size-4 animate-spin" />
          {t('settings.plugins.status.loading')}
        </p>
      ) : null}
      {state === 'failed' ? (
        <div role="alert" className="rounded-md border border-border bg-card p-3 flex items-start gap-3">
          <Icon name="error-warning" className="h-5 w-5 shrink-0 mt-0.5 text-[var(--status-error)]" />
          <div className="flex-1 min-w-0">
            <p className="typography-ui-label text-foreground">{t('settings.plugins.page.header.file')}</p>
            <p className="typography-micro text-muted-foreground mt-0.5">{t('settings.plugins.error.operation')}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>
            {t('settings.plugins.status.retry')}
          </Button>
        </div>
      ) : null}
      <Textarea
        id="native-local-extension-content"
        rows={16}
        value={content}
        onChange={event => setContent(event.target.value)}
        disabled={disabled || state !== 'ready'}
        className="w-full font-mono typography-meta min-h-[320px]"
        spellCheck={false}
        aria-label={t('settings.plugins.page.field.content')}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            autosave.requestSave();
          }
        }}
      />
    </div>
  );
};
