import React from 'react';
import type { OmpSettingsState } from '@ohpichamber/agent-contract';
import { CanonicalApiError, canonicalClient } from '@/api/canonicalClient';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui';
import { SettingsSection, SettingsFieldRow, SettingsCheckboxRow, SettingsChipGroup, SETTINGS_SPACE_ROW_CLASS, SETTINGS_WIDTH_SELECT_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { updateDesktopSettings } from '@/lib/persistence';
import { useUIStore } from '@/stores/useUIStore';

export const AssistanceTab: React.FC = () => {
  const { t } = useI18n();
  const draftStartersVisible = useUIStore((state) => state.draftStartersVisible);
  const setDraftStartersVisible = useUIStore((state) => state.setDraftStartersVisible);
  const sessionRecapEnabled = useUIStore((state) => state.sessionRecapEnabled);
  const setSessionRecapEnabled = useUIStore((state) => state.setSessionRecapEnabled);
  const settingsDirectory = useSettingsDirectory();
  const [ompState, setOmpState] = React.useState<OmpSettingsState | null>(null);
  const ompStateRef = React.useRef<OmpSettingsState | null>(null);
  ompStateRef.current = ompState;

  React.useEffect(() => {
    let active = true;
    const abort = new AbortController();
    void (async () => {
      try {
        if (!settingsDirectory) return;
        const workspace = await canonicalClient.resolveWorkspace(settingsDirectory, { signal: abort.signal });
        const snapshot = await canonicalClient.getOmpSettings(workspace.workspaceId, abort.signal);
        if (!active || abort.signal.aborted) return;
        setOmpState(snapshot);
        const recapSetting = snapshot.settings.find((s) => s.id === 'recap.enabled');
        if (typeof recapSetting?.value === 'boolean') {
          setSessionRecapEnabled(recapSetting.value);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      active = false;
      abort.abort();
    };
  }, [settingsDirectory, setSessionRecapEnabled]);

  const recapIdleSeconds = React.useMemo(() => {
    const raw = ompState?.settings.find((s) => s.id === 'recap.idleSeconds')?.value;
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 240;
  }, [ompState]);

  const handleSessionRecapChange = React.useCallback(async (enabled: boolean) => {
    const current = ompStateRef.current;
    if (!current) return;
    const previous = current.settings.find((s) => s.id === 'recap.enabled')?.value === true;
    setSessionRecapEnabled(enabled);
    try {
      const next = await canonicalClient.updateOmpSettings(current.workspaceId, {
        expectedRevision: current.revision,
        changes: [{ id: 'recap.enabled', value: enabled }],
      });
      setOmpState(next);
      void updateDesktopSettings({ sessionRecapEnabled: enabled });
    } catch (error) {
      if (error instanceof CanonicalApiError && error.problem.status === 409) {
        try {
          const latest = await canonicalClient.getOmpSettings(current.workspaceId);
          const next = await canonicalClient.updateOmpSettings(latest.workspaceId, {
            expectedRevision: latest.revision,
            changes: [{ id: 'recap.enabled', value: enabled }],
          });
          setOmpState(next);
          void updateDesktopSettings({ sessionRecapEnabled: enabled });
          return;
        } catch {
          // fall through to rollback
        }
      }
      setSessionRecapEnabled(previous);
      void updateDesktopSettings({ sessionRecapEnabled: previous });
    }
  }, [setSessionRecapEnabled]);

  const handleRecapIdleSecondsChange = React.useCallback(async (value: number) => {
    const current = ompStateRef.current;
    if (!current) return;
    const seconds = Number(value);
    try {
      const next = await canonicalClient.updateOmpSettings(current.workspaceId, {
        expectedRevision: current.revision,
        changes: [{ id: 'recap.idleSeconds', value: seconds }],
      });
      setOmpState(next);
    } catch (error) {
      if (error instanceof CanonicalApiError && error.problem.status === 409) {
        try {
          const latest = await canonicalClient.getOmpSettings(current.workspaceId);
          const next = await canonicalClient.updateOmpSettings(latest.workspaceId, {
            expectedRevision: latest.revision,
            changes: [{ id: 'recap.idleSeconds', value: seconds }],
          });
          setOmpState(next);
        } catch {
          // ignore
        }
      }
    }
  }, []);

  const suggestionGenerator = useUIStore((state) => state.suggestionGenerator);
  const setSuggestionGenerator = useUIStore((state) => state.setSuggestionGenerator);

  const suggestionGeneratorOptions = React.useMemo<Array<{ value: 'session' | 'small' | 'off'; label: string }>>(
    () => [
      { value: 'session', label: t('settings.ohpichamber.visual.option.suggestionGenerator.session') },
      { value: 'small', label: t('settings.ohpichamber.visual.option.suggestionGenerator.small') },
      { value: 'off', label: t('settings.ohpichamber.visual.option.suggestionGenerator.off') },
    ],
    [t],
  );

  const handleSuggestionGeneratorChange = React.useCallback(
    async (value: 'session' | 'small' | 'off') => {
      const previous = suggestionGenerator;
      setSuggestionGenerator(value);
      try {
        if (settingsDirectory) {
          const workspace = await canonicalClient.resolveWorkspace(settingsDirectory);
          const omp = await canonicalClient.getOmpSettings(workspace.workspaceId);
          await canonicalClient.updateOmpSettings(omp.workspaceId, {
            expectedRevision: omp.revision,
            changes: [{ id: 'suggestion.generator', value }],
          });
        }
        await updateDesktopSettings({ suggestionGenerator: value });
      } catch (error) {
        setSuggestionGenerator(previous);
        toast.error(error instanceof Error ? error.message : 'Failed to save suggestion generator setting');
      }
    },
    [suggestionGenerator, setSuggestionGenerator, settingsDirectory],
  );
  const sessionReviewOfferEnabled = useUIStore((state) => state.sessionReviewOfferEnabled);
  const setSessionReviewOfferEnabled = useUIStore((state) => state.setSessionReviewOfferEnabled);
  return (
    <>
      <SettingsSection
        title={t('settings.ohpichamber.visual.section.sessionAssistance')}
        settingsItem="chat.session-assistance"
        contentClassName={SETTINGS_SPACE_ROW_CLASS}
      >
        <SettingsCheckboxRow
          checked={draftStartersVisible}
          onChange={(enabled) => {
            setDraftStartersVisible(enabled);
            void updateDesktopSettings({ draftStartersVisible: enabled });
          }}
          label={t('settings.ohpichamber.visual.field.draftStartersVisible')}
          ariaLabel={t('settings.ohpichamber.visual.field.draftStartersVisibleAria')}
          settingsItem="chat.draft-starters-visible"
        />
        <SettingsCheckboxRow
          checked={sessionRecapEnabled}
          onChange={handleSessionRecapChange}
          label={t('settings.ohpichamber.visual.field.sessionRecap')}
          ariaLabel={t('settings.ohpichamber.visual.field.sessionRecapAria')}
          settingsItem="chat.session-recap"
        />
        {sessionRecapEnabled ? (
          <div className="ps-6 pb-1">
            <SettingsFieldRow
              label={t('settings.ohpichamber.visual.field.sessionRecapIdleSeconds')}
              settingsItem="chat.session-recap.idle-seconds"
              info={t('settings.ohpichamber.visual.field.sessionRecapIdleSecondsInfo')}
            >
              <Select
                value={String(recapIdleSeconds)}
                onValueChange={(val) => {
                  const num = Number(val);
                  if (Number.isFinite(num)) void handleRecapIdleSecondsChange(num);
                }}
              >
                <SelectTrigger
                  className={SETTINGS_WIDTH_SELECT_CLASS}
                  aria-label={t('settings.ohpichamber.visual.field.sessionRecapIdleSecondsAria')}
                >
                  <SelectValue>
                    {(val) => t('settings.ohpichamber.visual.field.sessionRecapIdleSecondsOption', { count: Number(val) || 240 })}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {[60, 120, 240, 300, 600].map((seconds) => (
                    <SelectItem key={seconds} value={String(seconds)}>
                      {t('settings.ohpichamber.visual.field.sessionRecapIdleSecondsOption', { count: seconds })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </SettingsFieldRow>
          </div>
        ) : null}
        <SettingsFieldRow
          label={t('settings.ohpichamber.visual.field.suggestionGenerator')}
          info={t('settings.ohpichamber.visual.field.suggestionGeneratorHint')}
          settingsItem="chat.suggestion-generator"
        >
          <SettingsChipGroup
            value={suggestionGenerator}
            options={suggestionGeneratorOptions}
            onChange={handleSuggestionGeneratorChange}
            aria-label={t('settings.ohpichamber.visual.field.suggestionGeneratorAria')}
          />
        </SettingsFieldRow>
        <SettingsCheckboxRow
          checked={sessionReviewOfferEnabled}
          onChange={setSessionReviewOfferEnabled}
          label={t('settings.ohpichamber.visual.field.sessionReviewOffer')}
          ariaLabel={t('settings.ohpichamber.visual.field.sessionReviewOffer')}
          info={t('settings.ohpichamber.visual.field.sessionReviewOfferInfo')}
          settingsItem="chat.session-review-offer"
        />
      </SettingsSection >

    </>
  );
};
