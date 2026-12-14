import React from 'react';
import type { JsonValue, ProblemDetails } from '@ohpichamber/agent-contract';
import { useI18n } from '@/lib/i18n';
import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { Icon } from '@/components/icon/Icon';
import type { I18nKey } from '@/lib/i18n/store';
import { useUIStore } from '@/stores/useUIStore';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { useSettingsModels } from '@/hooks/useSettingsModels';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import {
  SettingsFieldRow,
  SettingsSection,
  SETTINGS_HELPER_CLASS,
  SETTINGS_ICON_BUTTON_CLASS,
  SETTINGS_SPACE_ROW_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { CustomRoleDialog, type CustomRoleDialogState } from './CustomRoleDialog';
import { ModelPresetDialog, type ModelPresetDialogState, type ModelPresetSubmitInput } from './ModelPresetDialog';
import { ModelRoleEditor } from '@/components/sections/shared/ModelRoleEditor';
import { ModelRoleLinkRow } from '@/components/sections/shared/ModelRoleLinkRow';
import { useOmpPageSettings } from '@/components/sections/shared/useOmpPageSettings';
import {
  formatRoleDisplayValue,
  levelLabel,
  modelRoleChange,
  parseRolesRecord,
  reportModelRoleSaveProblem,
  roleSelector,
} from '@/components/sections/shared/modelRoleSelectors';
import {
  CHAT_ROLES,
  KIND_ROLES,
  LINKED_ROLES,
  deriveCustomRoleIds,
  modelTagDisplayName,
  parseModelTagsRecord,
  removeCustomRoleTag,
  saveCustomRoleTag,
} from './modelRoleLayout';
import {
  applyPresetChanges,
  deletePresetFromRecord,
  findActivePresetName,
  parseModelPresetsRecord,
  presetDraftFromCurrentRoles,
  presetRecordChanges,
  savePresetInRecord,
  type ModelPresetEntry,
} from './modelPresetLayout';
import { cn } from '@/lib/utils';

export const ModelRolesPage: React.FC = () => {
  const { t } = useI18n();
  const directory = useSettingsDirectory();
  const models = useSettingsModels(directory);
  const { state, updateSettings, loading, saving } = useOmpPageSettings('model-roles');
  const [customDialog, setCustomDialog] = React.useState<CustomRoleDialogState>(null);
  // Keep the original CAS inputs through a settings refresh or a 409 retry.
  const [pendingDraft, setDraft] = React.useState<{
    workspaceId: string;
    dialog: NonNullable<ModelPresetDialogState>;
    record: JsonValue | undefined;
    selected: string | null;
  } | null>(null);
  const draft = pendingDraft?.workspaceId === state?.workspaceId ? pendingDraft : null;
  const presetDialog = draft?.dialog ?? null;
  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const rolesValue = state?.settings.find((setting) => setting.id === 'modelRoles')?.value;
  const modelTagsValue = state?.settings.find((setting) => setting.id === 'modelTags')?.value;
  const registry = state?.settings.find((setting) => setting.id === 'modelPresets');
  const presetsValue = registry?.value;
  const selection = state?.settings.find((setting) => setting.id === 'modelPreset');
  const selected = typeof selection?.value === 'string' ? selection.value : null;
  const canChoose = selection !== undefined && selection.conditionActive !== false;
  const canEdit = registry !== undefined && registry.conditionActive !== false;
  const openPresetDialog = (dialog: NonNullable<ModelPresetDialogState>) => {
    if (state) setDraft({ workspaceId: state.workspaceId, dialog, record: presetsValue, selected });
  };

  const roleSelectors = React.useMemo(
    () => Object.fromEntries(Object.entries(parseRolesRecord(rolesValue)).map(([role, value]) => [role, roleSelector(value)])),
    [rolesValue],
  );
  const modelTags = React.useMemo(() => parseModelTagsRecord(modelTagsValue), [modelTagsValue]);
  const customRoleIds = React.useMemo(
    () => deriveCustomRoleIds(rolesValue, modelTagsValue),
    [rolesValue, modelTagsValue],
  );
  const presets = React.useMemo(() => parseModelPresetsRecord(presetsValue), [presetsValue]);
  const presetNames = React.useMemo(
    () => Object.keys(presets).sort((a, b) => a.localeCompare(b)),
    [presets],
  );

  const globalLevel = React.useMemo(() => {
    const value = state?.settings.find((setting) => setting.id === 'defaultThinkingLevel')?.value;
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }, [state]);
  const activePresetName = findActivePresetName(presets, selected);
  const presetInitialEntry = React.useMemo((): ModelPresetEntry => {
    if (presetDialog?.mode === 'edit') {
      const lookup = presets[presetDialog.name];
      if (lookup?.kind === 'valid') return lookup.preset;
    }
    return presetDraftFromCurrentRoles(rolesValue, globalLevel);
  }, [globalLevel, presetDialog, presets, rolesValue]);

  const reportSaveProblem = React.useCallback((problem: ProblemDetails | null) => {
    reportModelRoleSaveProblem(problem, t);
  }, [t]);

  const setRole = React.useCallback(async (role: string, selector: string) => {
    let observedProblem: ProblemDetails | null = null;
    const saved = await updateSettings((state) => [modelRoleChange(state, role, selector)], {
      onProblem: (problem) => { observedProblem = problem; },
    });
    if (!saved) reportSaveProblem(observedProblem);
  }, [reportSaveProblem, updateSettings]);

  const handleSaveCustomRole = React.useCallback(async (input: {
    mode: 'add' | 'edit';
    roleId: string;
    displayName: string;
    selector: string;
  }): Promise<boolean> => {
    let observedProblem: ProblemDetails | null = null;
    const saved = await updateSettings(
      (latest) => {
        const latestTags = latest.settings.find((setting) => setting.id === 'modelTags')?.value;
        const roleUpdate = modelRoleChange(latest, input.roleId, input.selector);
        const hasAssignment = input.selector.trim().length > 0;
        const nextTags = saveCustomRoleTag(latestTags, input.roleId, input.displayName, hasAssignment);
        return [
          roleUpdate,
          { id: 'modelTags', value: nextTags },
        ];
      },
      { onProblem: (problem) => { observedProblem = problem; } },
    );
    if (!saved) reportSaveProblem(observedProblem);
    return saved;
  }, [reportSaveProblem, updateSettings]);

  const handleDeleteCustomRole = React.useCallback(async (roleId: string) => {
    const displayName = modelTagDisplayName(modelTags[roleId]);
    const confirmed = await confirm({
      title: t('settings.omp.modelRoles.custom.deleteConfirm.title', { role: displayName || roleId }),
      message: t('settings.omp.modelRoles.custom.deleteConfirm.message', { role: roleId }),
      action: t('settings.common.actions.delete'),
      destructive: true,
    });
    if (!confirmed) return;

    let observedProblem: ProblemDetails | null = null;
    const saved = await updateSettings(
      (latest) => {
        const latestTags = latest.settings.find((setting) => setting.id === 'modelTags')?.value;
        return [
          modelRoleChange(latest, roleId, ''),
          { id: 'modelTags', value: removeCustomRoleTag(latestTags, roleId) },
        ];
      },
      { onProblem: (problem) => { observedProblem = problem; } },
    );
    if (!saved) reportSaveProblem(observedProblem);
  }, [confirm, modelTags, reportSaveProblem, t, updateSettings]);
  const handleSavePreset = React.useCallback(async (input: ModelPresetSubmitInput): Promise<boolean> => {
    if (!draft || !canEdit) return false;
    const value = savePresetInRecord(draft.record, input.name, input.entry, input.originalName);
    let observedProblem: ProblemDetails | null = null;
    const saved = await updateSettings(
      latest => presetRecordChanges(
        draft.record, value, draft.selected, input.originalName, input.name,
        latest.settings.find(setting => setting.id === 'modelPreset')?.value,
      ),
      { onProblem: (problem) => { observedProblem = problem; } },
    );
    if (!saved) reportSaveProblem(observedProblem);
    return saved;
  }, [canEdit, draft, reportSaveProblem, updateSettings]);

  const handleDeletePreset = React.useCallback(async (name: string) => {
    const confirmed = await confirm({
      title: t('settings.omp.modelRoles.presets.deleteConfirm.title', { name }),
      message: t('settings.omp.modelRoles.presets.deleteConfirm.message', { name }),
      action: t('settings.common.actions.delete'),
      destructive: true,
    });
    if (!confirmed) return;

    let observedProblem: ProblemDetails | null = null;
    const saved = await updateSettings(
      latest => presetRecordChanges(
        presetsValue, deletePresetFromRecord(presetsValue, name), selected, name, undefined,
        latest.settings.find(setting => setting.id === 'modelPreset')?.value,
      ),
      { onProblem: (problem) => { observedProblem = problem; } },
    );
    if (!saved) reportSaveProblem(observedProblem);
  }, [confirm, presetsValue, reportSaveProblem, selected, t, updateSettings]);

  const handleApplyPreset = React.useCallback(async (name: string | null) => {
    if (!canChoose) return;
    let observedProblem: ProblemDetails | null = null;
    const saved = await updateSettings(
      () => applyPresetChanges(name, selected),
      { onProblem: (problem) => { observedProblem = problem; } },
    );
    if (!saved) reportSaveProblem(observedProblem);
  }, [canChoose, reportSaveProblem, selected, updateSettings]);

  const formatPresetSummary = (preset: ModelPresetEntry): string => {
    const roleCount = Object.keys(preset.modelRoles).length;
    const countLabel = roleCount === 0
      ? t('settings.omp.modelRoles.presets.rolesEmpty')
      : roleCount === 1
        ? t('settings.omp.modelRoles.presets.roleCountOne')
        : t('settings.omp.modelRoles.presets.roleCountMany', { count: roleCount });
    const parts: string[] = [countLabel];
    if (preset.modelRoles.default) {
      parts.push(formatRoleDisplayValue(preset.modelRoles.default, models, t));
    }
    if (preset.defaultThinkingLevel) {
      parts.push(levelLabel(t, preset.defaultThinkingLevel));
    }
    return parts.join(' · ');
  };

  const renderRole = (role: string) => {
    const label = t(`settings.omp.modelRoles.role.${role}.label` as I18nKey);
    const info = t(`settings.omp.modelRoles.role.${role}.desc` as I18nKey);
    const linked = LINKED_ROLES[role];
    if (linked) {
      return (
        <ModelRoleLinkRow
          key={role}
          label={label}
          info={info}
          value={roleSelectors[role] || t('settings.omp.modelRoles.inheritFallback')}
          linkLabel={t(linked.linkKey)}
          onOpen={() => useUIStore.getState().requestSettingsJump(linked.page, linked.item ?? null)}
          settingsItem={`omp.modelRoles.${role}`}
        />
      );
    }
    return (
      <ModelRoleEditor
        key={role}
        role={role}
        roles={roleSelectors}
        models={models}
        directory={directory ?? undefined}
        globalLevel={globalLevel}
        disabled={loading || !state}
        label={label}
        info={info}
        settingsItem={`omp.modelRoles.${role}`}
        onChange={(selector) => void setRole(role, selector)}
      />
    );
  };

  return (
    <SettingsPageLayout
      title={t('settings.page.modelRoles.title')}
      description={t('settings.page.modelRoles.description')}
      showSaveStatus
    >
      <SettingsSection
        title={t('settings.omp.modelRoles.section.chat.title')}
        description={t('settings.omp.modelRoles.section.chat.description')}
        divider={false}
        settingsItem="model-roles.section.chat"
      >
        <div className={SETTINGS_SPACE_ROW_CLASS}>{CHAT_ROLES.map(renderRole)}</div>
      </SettingsSection>
      <SettingsSection
        title={t('settings.omp.modelRoles.section.kind.title')}
        description={t('settings.omp.modelRoles.section.kind.description')}
        settingsItem="model-roles.section.kind"
      >
        <div className={SETTINGS_SPACE_ROW_CLASS}>{KIND_ROLES.map(renderRole)}</div>
      </SettingsSection>
      <SettingsSection
        title={t('settings.omp.modelRoles.section.custom.title')}
        description={t('settings.omp.modelRoles.section.custom.description')}
        settingsItem="model-roles.section.custom"
        headerAction={(
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || !state || saving}
            onClick={() => setCustomDialog({ mode: 'add' })}
          >
            <Icon name="add" className="size-3.5" />
            {t('settings.omp.modelRoles.custom.addButton')}
          </Button>
        )}
      >
        {customRoleIds.length > 0 ? (
          <div className={SETTINGS_SPACE_ROW_CLASS}>
            {customRoleIds.map((roleId) => {
              const displayName = modelTagDisplayName(modelTags[roleId]);
              const rowLabel = displayName || roleId;
              return (
                <ModelRoleEditor
                  key={roleId}
                  role={roleId}
                  roles={roleSelectors}
                  models={models}
                  directory={directory ?? undefined}
                  globalLevel={globalLevel}
                  disabled={loading || !state}
                  label={rowLabel}
                  labelAccessory={displayName && displayName !== roleId ? (
                    <span className="typography-micro shrink-0 font-mono text-muted-foreground">
                      @{roleId}
                    </span>
                  ) : undefined}
                  settingsItem={`omp.modelRoles.${roleId}`}
                  onChange={(selector) => void setRole(roleId, selector)}
                  trailingAccessory={(
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={loading || !state || saving}
                        className={cn(SETTINGS_ICON_BUTTON_CLASS, 'shrink-0')}
                        aria-label={t('settings.omp.modelRoles.custom.editAria', { role: rowLabel })}
                        title={t('settings.omp.modelRoles.custom.editAria', { role: rowLabel })}
                        onClick={() => setCustomDialog({ mode: 'edit', roleId })}
                      >
                        <Icon name="pencil" className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={loading || !state || saving}
                        className={cn(SETTINGS_ICON_BUTTON_CLASS, 'shrink-0 hover:text-[var(--status-error)]')}
                        aria-label={t('settings.omp.modelRoles.custom.deleteAria', { role: rowLabel })}
                        title={t('settings.omp.modelRoles.custom.deleteAria', { role: rowLabel })}
                        onClick={() => void handleDeleteCustomRole(roleId)}
                      >
                        <Icon name="delete-bin" className="size-3.5" />
                      </Button>
                    </>
                  )}
                />
              );
            })}
          </div>
        ) : (
          <p className={SETTINGS_HELPER_CLASS}>{t('settings.omp.modelRoles.custom.empty')}</p>
        )}
      </SettingsSection>
      <SettingsSection
        title={t('settings.omp.modelRoles.section.presets.title')}
        description={t('settings.omp.modelRoles.section.presets.description')}
        settingsItem="model-roles.section.presets"
        headerAction={(
          <div className="flex flex-wrap items-center gap-2">
            {selected !== null ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loading || saving || !canChoose}
                onClick={() => void handleApplyPreset(null)}
              >
                {t('settings.omp.modelRoles.presets.clearDefault')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading || saving || !canEdit}
              onClick={() => openPresetDialog({ mode: 'add' })}
            >
              <Icon name="add" className="size-3.5" />
              {t('settings.omp.modelRoles.presets.addButton')}
            </Button>
          </div>
        )}
      >
        {selection?.conditionActive === false ? (
          <p className={SETTINGS_HELPER_CLASS}>{t('settings.omp.modelRoles.presets.overridden')}</p>
        ) : null}
        {presetNames.length > 0 ? (
          <div className={SETTINGS_SPACE_ROW_CLASS}>
            {presetNames.map((name) => {
              const lookup = presets[name];
              const isValid = lookup?.kind === 'valid';
              const isActive = activePresetName === name;
              const description = lookup?.kind === 'valid'
                ? formatPresetSummary(lookup.preset)
                : t('settings.omp.modelRoles.presets.invalidSummary');
              return (
                <SettingsFieldRow
                  key={name}
                  label={name}
                  labelAccessory={isActive ? (
                    <span className="shrink-0 typography-micro px-1 rounded leading-none pb-px bg-[var(--interactive-selection)] text-[var(--interactive-selection-foreground)]">
                      {t('settings.omp.modelRoles.presets.activeBadge')}
                    </span>
                  ) : !isValid ? (
                    <span className="shrink-0 typography-micro px-1 rounded leading-none pb-px text-[var(--status-error)] bg-[var(--status-error)]/10">
                      {t('settings.omp.modelRoles.presets.invalidBadge')}
                    </span>
                  ) : undefined}
                  description={description}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={loading || saving || !canChoose || !isValid || isActive}
                      aria-label={t('settings.omp.modelRoles.presets.applyAria', { name })}
                      onClick={() => {
                        if (isValid) void handleApplyPreset(name);
                      }}
                    >
                      {t('settings.omp.modelRoles.presets.applyButton')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={loading || saving || !canEdit || !isValid}
                      className={cn(SETTINGS_ICON_BUTTON_CLASS, 'shrink-0')}
                      aria-label={t('settings.omp.modelRoles.presets.editAria', { name })}
                      title={t('settings.omp.modelRoles.presets.editAria', { name })}
                      onClick={() => openPresetDialog({ mode: 'edit', name })}
                    >
                      <Icon name="pencil" className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={loading || saving || !canEdit}
                      className={cn(SETTINGS_ICON_BUTTON_CLASS, 'shrink-0 hover:text-[var(--status-error)]')}
                      aria-label={t('settings.omp.modelRoles.presets.deleteAria', { name })}
                      title={t('settings.omp.modelRoles.presets.deleteAria', { name })}
                      onClick={() => void handleDeletePreset(name)}
                    >
                      <Icon name="delete-bin" className="size-3.5" />
                    </Button>
                  </div>
                </SettingsFieldRow>
              );
            })}
          </div>
        ) : (
          <p className={SETTINGS_HELPER_CLASS}>{t('settings.omp.modelRoles.presets.empty')}</p>
        )}
      </SettingsSection>
      <CustomRoleDialog
        dialogState={customDialog}
        existingCustomIds={customRoleIds}
        roleSelectors={roleSelectors}
        modelTags={modelTags}
        models={models}
        directory={directory ?? undefined}
        globalLevel={globalLevel}
        saving={saving}
        onOpenChange={(open) => {
          if (!open) setCustomDialog(null);
        }}
        onSubmit={handleSaveCustomRole}
      />
      <ModelPresetDialog
        dialogState={presetDialog}
        existingNames={presetNames}
        initialEntry={presetInitialEntry}
        models={models}
        customRoleIds={customRoleIds}
        modelTags={modelTags}
        directory={directory ?? undefined}
        globalLevel={globalLevel}
        saving={saving}
        onOpenChange={(open) => {
          if (!open) setDraft(null);
        }}
        onSubmit={handleSavePreset}
      />
      {confirmDialog}
    </SettingsPageLayout>
  );
};
