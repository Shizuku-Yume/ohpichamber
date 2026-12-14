import * as React from 'react';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { ScrollShadow } from '@/components/ui/ScrollShadow';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { NumberInput } from '@/components/ui/number-input';
import { Button } from '@/components/ui/button';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { toast } from '@/components/ui';
import { ModelSelector } from '@/components/sections/agents/ModelSelector';
import { CommandAutocomplete, type CommandAutocompleteHandle, type CommandInfo } from '@/components/chat/CommandAutocomplete';
import { FileMentionAutocomplete, type FileMentionHandle } from '@/components/chat/FileMentionAutocomplete';
import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useConfigStore } from '@/stores/useConfigStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import type { ScheduledTask } from '@/lib/scheduledTasksApi';
import { useI18n } from '@/lib/i18n';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore, refreshGlobalSessions } from '@/stores/useGlobalSessionsStore';
import { useAllLiveSessions } from '@/sync/sync-context';
import { CHAT_DRAFT_PROJECT_ID, isChatDirectoryPath } from '@/lib/chatDirectories';
import { SettingsStackedField } from '@/components/sections/shared/SettingsSection';
import { toDraft, type ScheduledTaskDraft } from './scheduledTaskEditorDraft';
import { buildEditorPayload, validateDraft } from './scheduledTaskEditorForm';
import { FieldLabel } from './ScheduledTaskFieldLabel';
import { ScheduleFields, ScheduleTypeField } from './ScheduledTaskScheduleFields';

const EDITOR_TOGGLE_BUTTON_CLASS = 'flex h-6 w-6 cursor-pointer items-center justify-center text-foreground transition-none outline-none focus:outline-none flex-shrink-0';

export function ScheduledTaskEditorDialog(props: {
  open: boolean;
  task: ScheduledTask | null;
  projectId: string;
  onOpenChange: (open: boolean) => void;
  onSave: (draft: Partial<ScheduledTask>) => Promise<void>;
}) {
  const { open, task, onOpenChange, onSave } = props;
  const { t } = useI18n();
  const globalSessions = useGlobalSessionsStore((state) => state.activeSessions);
  const liveSessions = useAllLiveSessions();
  const projects = useProjectsStore((state) => state.projects);
  const worktrees = useSessionWorktreeStore((state) => state.availableWorktreesByProject);
  const sessions = React.useMemo(() => {
    const merged = new Map(globalSessions.map((session) => [session.sessionId, session]));
    for (const session of liveSessions) merged.set(session.sessionId, session);
    const project = projects.find((entry) => entry.id === props.projectId);
    const roots = [project?.path, ...(worktrees.get(props.projectId) ?? []).map((tree) => tree.path)]
      .filter((root): root is string => root !== undefined);
    return [...merged.values()].filter((session) => session.archivedAt === undefined && (
      props.projectId === CHAT_DRAFT_PROJECT_ID ? isChatDirectoryPath(resolveGlobalSessionDirectory(session) ?? '')
        : roots.some((root) => resolveGlobalSessionDirectory(session) === root || resolveGlobalSessionDirectory(session)?.startsWith(`${root}/`))
    ));
  }, [globalSessions, liveSessions, projects, worktrees, props.projectId]);
  React.useEffect(() => {
    if (open) void refreshGlobalSessions().catch(() => undefined);
  }, [open]);
  const loadProviders = useConfigStore((state) => state.loadProviders);
  const projectDirectory = projects.find((project) => project.id === props.projectId)?.path ?? null;
  const providers = useConfigStore((state) => state.providers);
  const currentProviderID = useConfigStore((state) => state.currentProviderId);
  const currentModelID = useConfigStore((state) => state.currentModelId);
  const currentVariant = useConfigStore((state) => state.currentVariant || '');
  const isMobile = useUIStore((state) => state.isMobile);

  const initialDraft = React.useCallback(() => toDraft(task, {
    providerID: currentProviderID,
    modelID: currentModelID,
    variant: currentVariant,
    agent: '',
  }), [task, currentProviderID, currentModelID, currentVariant]);
  const [draft, setDraft] = React.useState(initialDraft);
  const [saving, setSaving] = React.useState(false);
  const [showFileMention, setShowFileMention] = React.useState(false);
  const [mentionQuery, setMentionQuery] = React.useState('');
  const [showCommandAutocomplete, setShowCommandAutocomplete] = React.useState(false);
  const [commandQuery, setCommandQuery] = React.useState('');
  const promptTextareaRef = React.useRef<HTMLTextAreaElement>(null);
  const mentionRef = React.useRef<FileMentionHandle>(null);
  const commandRef = React.useRef<CommandAutocompleteHandle>(null);

  React.useEffect(() => {
    if (!open) {
      return;
    }
    void loadProviders({ source: 'scheduledTaskEditor' });
  }, [open, loadProviders, projectDirectory]);

  React.useEffect(() => {
    if (!open) {
      return;
    }
    setDraft(initialDraft());
    setShowCommandAutocomplete(false);
    setShowFileMention(false);
    setCommandQuery('');
    setMentionQuery('');
  }, [open, initialDraft]);

  const variantOptions = React.useMemo(() => {
    const provider = providers.find((item) => item.providerId === draft.execution.providerID);
    const model = provider?.models?.find((item) => item.modelId === draft.execution.modelID);
    return model?.variants.map((entry) => entry.variant) ?? [];
  }, [providers, draft.execution.providerID, draft.execution.modelID]);
  const hasVariantOptions = variantOptions.length > 0;
  const selectedVariantValue = React.useMemo(() => {
    if (!hasVariantOptions) {
      return '__default';
    }
    if (!draft.execution.variant) {
      return '__default';
    }
    return variantOptions.includes(draft.execution.variant) ? draft.execution.variant : '__default';
  }, [draft.execution.variant, hasVariantOptions, variantOptions]);

  React.useEffect(() => {
    if (hasVariantOptions || !draft.execution.variant) {
      return;
    }
    setDraft((prev) => ({
      ...prev,
      execution: {
        ...prev.execution,
        variant: '',
      },
    }));
  }, [hasVariantOptions, draft.execution.variant]);

  const updateAutocompleteState = React.useCallback((value: string, cursorPosition: number) => {
    if (value.startsWith('/')) {
      const firstSpace = value.indexOf(' ');
      const firstNewline = value.indexOf('\n');
      const commandEnd = Math.min(
        firstSpace === -1 ? value.length : firstSpace,
        firstNewline === -1 ? value.length : firstNewline,
      );

      if (cursorPosition <= commandEnd && firstSpace === -1) {
        setCommandQuery(value.substring(1, commandEnd));
        setShowCommandAutocomplete(true);
        setShowFileMention(false);
        return;
      }
    }

    setShowCommandAutocomplete(false);

    const textBeforeCursor = value.substring(0, cursorPosition);

    const lastAtSymbol = textBeforeCursor.lastIndexOf('@');
    if (lastAtSymbol !== -1) {
      const charBefore = lastAtSymbol > 0 ? textBeforeCursor[lastAtSymbol - 1] : null;
      const textAfterAt = textBeforeCursor.substring(lastAtSymbol + 1);
      const isWordBoundary = !charBefore || /\s/.test(charBefore);
      if (isWordBoundary && !textAfterAt.includes(' ') && !textAfterAt.includes('\n')) {
        setMentionQuery(textAfterAt);
        setShowFileMention(true);
      } else {
        setShowFileMention(false);
      }
      return;
    }

    setShowFileMention(false);
  }, []);

  const setPromptValue = React.useCallback((value: string) => {
    setDraft((prev) => ({
      ...prev,
      execution: {
        ...prev.execution,
        prompt: value,
      },
    }));
  }, []);

  const handleFileSelect = React.useCallback((file: { name: string; path: string; relativePath?: string }) => {
    const promptValue = draft.execution.prompt;
    const textarea = promptTextareaRef.current;
    const cursorPosition = textarea?.selectionStart ?? promptValue.length;
    const textBeforeCursor = promptValue.substring(0, cursorPosition);
    const lastAtSymbol = textBeforeCursor.lastIndexOf('@');
    const mentionPath = (file.relativePath && file.relativePath.trim().length > 0)
      ? file.relativePath.trim()
      : (file.path || file.name);

    const startIndex = lastAtSymbol !== -1 ? lastAtSymbol : cursorPosition;
    const nextPrompt = `${promptValue.substring(0, startIndex)}@${mentionPath} ${promptValue.substring(cursorPosition)}`;
    const nextCursor = startIndex + mentionPath.length + 2;

    setPromptValue(nextPrompt);
    setShowFileMention(false);
    setMentionQuery('');

    requestAnimationFrame(() => {
      const currentTextarea = promptTextareaRef.current;
      if (currentTextarea) {
        currentTextarea.selectionStart = nextCursor;
        currentTextarea.selectionEnd = nextCursor;
        currentTextarea.focus();
      }
      updateAutocompleteState(nextPrompt, nextCursor);
    });
  }, [draft.execution.prompt, setPromptValue, updateAutocompleteState]);

  const handleCommandSelect = React.useCallback((command: CommandInfo) => {
    const nextPrompt = `/${command.name} `;
    setPromptValue(nextPrompt);
    setShowCommandAutocomplete(false);
    setCommandQuery('');

    requestAnimationFrame(() => {
      const currentTextarea = promptTextareaRef.current;
      if (currentTextarea) {
        currentTextarea.focus();
        currentTextarea.selectionStart = currentTextarea.value.length;
        currentTextarea.selectionEnd = currentTextarea.value.length;
      }
      updateAutocompleteState(nextPrompt, nextPrompt.length);
    });
  }, [setPromptValue, updateAutocompleteState]);

  const handlePromptKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showCommandAutocomplete && commandRef.current) {
      if (event.key === 'Enter' || event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        commandRef.current.handleKeyDown(event.key);
        return;
      }
    }

    if (showFileMention && mentionRef.current) {
      if (event.key === 'Enter' || event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault();
        mentionRef.current.handleKeyDown(event.key);
      }
    }

  }, [showCommandAutocomplete, showFileMention]);

  const handleSubmit = React.useCallback(async () => {
    const validationError = validateDraft(draft);
    if (validationError) {
      toast.error(t(validationError));
      return;
    }

    const payload = buildEditorPayload(draft);

    setSaving(true);
    try {
      await onSave(payload);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('sessions.scheduledTasks.editor.toast.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [draft, onOpenChange, onSave, t]);

  const descriptionId = React.useId();
  const hasOpenFloatingMenu = React.useCallback(() => {
    return Boolean(
      document.querySelector(
        '[data-slot="dropdown-menu-content"][data-open], [data-slot="select-content"][data-open]'
      )
    );
  }, []);

  const title = task ? t('sessions.scheduledTasks.editor.title.edit') : t('sessions.scheduledTasks.editor.title.new');
  const description = t('sessions.scheduledTasks.editor.description');

  const changeSchedule = (changes: Partial<ScheduledTaskDraft['schedule']>) => {
    setDraft((prev) => ({ ...prev, schedule: { ...prev.schedule, ...changes } }));
  };

  const formBody = (
    <div className="flex flex-col gap-5">
      <SettingsStackedField label={t('sessions.scheduledTasks.editor.sessionMode')}>
        <Select value={draft.sessionMode} onValueChange={(value: 'new' | 'existing') => setDraft((prev) => ({
          ...prev, sessionMode: value,
        }))}>
          <SelectTrigger><SelectValue>{draft.sessionMode === 'existing' ? t('sessions.scheduledTasks.editor.existingSession') : t('sessions.scheduledTasks.editor.newSession')}</SelectValue></SelectTrigger>
          <SelectContent>
            <SelectItem value="new">{t('sessions.scheduledTasks.editor.newSession')}</SelectItem>
            <SelectItem value="existing">{t('sessions.scheduledTasks.editor.existingSession')}</SelectItem>
          </SelectContent>
        </Select>
      </SettingsStackedField>
      {draft.sessionMode === 'existing' ? (
        <SettingsStackedField label={t('sessions.scheduledTasks.editor.targetSession')} info={t('sessions.scheduledTasks.editor.targetHint')}>
          <Select value={draft.targetSessionId} onValueChange={(targetSessionId) => setDraft((prev) => ({ ...prev, targetSessionId }))}>
            <SelectTrigger><SelectValue placeholder={t('sessions.scheduledTasks.editor.targetSession')}>
              {sessions.find((session) => session.sessionId === draft.targetSessionId)?.title || draft.targetSessionId || undefined}
            </SelectValue></SelectTrigger>
            <SelectContent>
              {sessions.map((session) => <SelectItem key={session.sessionId} value={session.sessionId}>{session.title || session.sessionId}</SelectItem>)}
            </SelectContent>
          </Select>
        </SettingsStackedField>
      ) : null}
      <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor="sched-name" required>{t('sessions.scheduledTasks.editor.taskName.label')}</FieldLabel>
          <Input
            id="sched-name"
            value={draft.name}
            onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
            placeholder={t('sessions.scheduledTasks.editor.taskName.placeholder')}
            maxLength={80}
            className="w-full sm:max-w-[220px]"
          />
        </div>

        <ScheduleTypeField schedule={draft.schedule} onChange={changeSchedule} />
      </div>

      <ScheduleFields schedule={draft.schedule} onChange={changeSchedule} />

      <label className="inline-flex cursor-pointer items-center gap-2">
        <Checkbox
          checked={draft.execution.useDefaults}
          onChange={(useDefaults) => setDraft((prev) => ({
            ...prev,
            execution: { ...prev.execution, useDefaults },
          }))}
          ariaLabel={t('sessions.scheduledTasks.editor.useDefaults.label')}
        />
        <span className="typography-meta">{t('sessions.scheduledTasks.editor.useDefaults.label')}</span>
      </label>

      {draft.execution.useDefaults ? (
        <p className="typography-meta text-muted-foreground">{draft.sessionMode === 'existing' ? t('sessions.scheduledTasks.editor.targetHint') : t('sessions.scheduledTasks.editor.useDefaults.hint')}</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1">
              <FieldLabel required>{t('sessions.scheduledTasks.editor.model.label')}</FieldLabel>
              <ModelSelector
                providerId={draft.execution.providerID}
                modelId={draft.execution.modelID}
                onChange={(providerID, modelID) => {
                  setDraft((prev) => ({
                    ...prev,
                    execution: {
                      ...prev.execution,
                      providerID,
                      modelID,
                      variant: '',
                    },
                  }));
                }}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <FieldLabel>{t('sessions.scheduledTasks.editor.thinkingLevel.label')}</FieldLabel>
              <Select
                value={selectedVariantValue}
                disabled={!hasVariantOptions}
                onValueChange={(value) => {
                  setDraft((prev) => ({
                    ...prev,
                    execution: {
                      ...prev.execution,
                      variant: value === '__default' ? '' : value,
                    },
                  }));
                }}
              >
                <SelectTrigger className="w-fit max-w-full">
                  <SelectValue>
                    {(value) => value === '__default'
                      ? t('sessions.scheduledTasks.editor.thinkingLevel.default')
                      : value}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__default">{t('sessions.scheduledTasks.editor.thinkingLevel.default')}</SelectItem>
                  {variantOptions.map((variant) => (
                    <SelectItem key={variant} value={variant}>{variant}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

        </>
      )}

      <div className="flex flex-col gap-1">
        <FieldLabel htmlFor="sched-prompt" required>{t('sessions.scheduledTasks.editor.prompt.label')}</FieldLabel>
        <div className="relative">
          <Textarea
            id="sched-prompt"
            ref={promptTextareaRef}
            value={draft.execution.prompt}
            onChange={(event) => {
              const nextPrompt = event.target.value;
              setPromptValue(nextPrompt);
              const cursorPosition = event.target.selectionStart ?? nextPrompt.length;
              updateAutocompleteState(nextPrompt, cursorPosition);
            }}
            onKeyDown={handlePromptKeyDown}
            rows={8}
            placeholder={t('sessions.scheduledTasks.editor.prompt.placeholder')}
            className="typography-meta min-h-[120px] max-h-[300px] resize-none overflow-y-auto"
          />

          {showCommandAutocomplete ? (
            <CommandAutocomplete
              ref={commandRef}
              searchQuery={commandQuery}
              onCommandSelect={handleCommandSelect}
              onClose={() => setShowCommandAutocomplete(false)}
              style={{
                left: 0,
                top: 'auto',
                bottom: 'calc(100% + 6px)',
                marginBottom: 0,
                maxWidth: '100%',
              }}
            />
          ) : null}

          {showFileMention ? (
            <FileMentionAutocomplete
              ref={mentionRef}
              searchQuery={mentionQuery}
              onFileSelect={handleFileSelect}
              onClose={() => setShowFileMention(false)}
              style={{
                left: 0,
                top: 'auto',
                bottom: 'calc(100% + 6px)',
                marginBottom: 0,
                maxWidth: '100%',
              }}
            />
          ) : null}

        </div>
      </div>

      {draft.sessionMode === 'new' && draft.execution.goalEnabled ? (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={draft.execution.goalTokenBudget !== null}
              onChange={(hasBudget) => setDraft((prev) => ({
                ...prev,
                execution: { ...prev.execution, goalTokenBudget: hasBudget ? 200_000 : null },
              }))}
              ariaLabel={t('sessions.scheduledTasks.editor.goal.budgetAria')}
            />
            <span className="typography-meta">{t('sessions.scheduledTasks.editor.goal.budgetLabel')}</span>
          </label>
          {draft.execution.goalTokenBudget !== null ? (
            <NumberInput
              value={draft.execution.goalTokenBudget}
              onValueChange={(value) => {
                if (Number.isFinite(value) && value > 0) {
                  setDraft((prev) => ({
                    ...prev,
                    execution: { ...prev.execution, goalTokenBudget: Math.floor(value) },
                  }));
                }
              }}
              min={1000}
              max={100000000}
              step={50000}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const footerRow = (
    <div className="flex items-center justify-between gap-3">
      <label className="inline-flex items-center gap-2">
        <Checkbox
          checked={draft.enabled}
          onChange={(enabled) => setDraft((prev) => ({ ...prev, enabled }))}
          ariaLabel={t('sessions.scheduledTasks.editor.enabled.aria')}
        />
        <span className="typography-meta">{t('sessions.scheduledTasks.editor.enabled.label')}</span>
      </label>

      <div className="flex items-center gap-2">
        {draft.sessionMode === 'new' ? <>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(EDITOR_TOGGLE_BUTTON_CLASS)}
                onClick={() => setDraft((prev) => ({
                  ...prev,
                  execution: { ...prev.execution, permissionAutoAccept: !prev.execution.permissionAutoAccept },
                }))}
                aria-pressed={draft.execution.permissionAutoAccept}
                aria-label={t('sessions.scheduledTasks.editor.permissionAutoAccept.aria')}
              >
                {draft.execution.permissionAutoAccept ? (
                  <Icon name="shield-check" className="h-[18px] w-[18px]" style={{ color: 'var(--status-info)' }} aria-hidden="true" />
                ) : (
                  <Icon name="shield-user" className="h-[18px] w-[18px]" aria-hidden="true" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>{t('sessions.scheduledTasks.editor.permissionAutoAccept.label')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                className={cn(EDITOR_TOGGLE_BUTTON_CLASS, draft.execution.goalEnabled && 'text-[var(--status-info)]')}
                onClick={() => setDraft((prev) => ({
                  ...prev,
                  execution: { ...prev.execution, goalEnabled: !prev.execution.goalEnabled },
                }))}
                aria-pressed={draft.execution.goalEnabled}
                aria-label={t('sessions.scheduledTasks.editor.goal.aria')}
              >
                {draft.execution.goalEnabled ? (
                  <Icon name="target-fill" className="h-[18px] w-[18px] text-current" aria-hidden="true" />
                ) : (
                  <Icon name="target" className="h-[18px] w-[18px] text-current" aria-hidden="true" />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>{t('sessions.scheduledTasks.editor.goal.label')}</TooltipContent>
          </Tooltip>
        </> : null}
        <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>
          {t('sessions.scheduledTasks.editor.actions.cancel')}
        </Button>
        <Button type="button" size="sm" onClick={handleSubmit} disabled={saving}>
          {saving ? t('sessions.scheduledTasks.editor.actions.saving') : t('sessions.scheduledTasks.editor.actions.save')}
        </Button>
      </div>
    </div>
  );

  if (isMobile) {
    return (
      <MobileOverlayPanel
        open={open}
        title={title}
        onClose={() => onOpenChange(false)}
        contentMaxHeightClassName="max-h-[min(80vh,640px)]"
        renderHeader={(closeButton) => (
          <div className="flex flex-col gap-1 border-b border-border/40 px-3 py-2">
            <div className="flex items-center justify-between gap-2">
              <h2 className="typography-ui-label font-semibold text-foreground">{title}</h2>
              {closeButton}
            </div>
            <p className="typography-micro text-muted-foreground">{description}</p>
          </div>
        )}
        footer={footerRow}
      >
        {formBody}
      </MobileOverlayPanel>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && hasOpenFloatingMenu()) {
          return;
        }
        onOpenChange(next);
      }}
    >
      <DialogContent
        aria-describedby={descriptionId}
        className="!max-w-[720px] w-[90vw] h-[680px] max-h-[85vh] gap-0 p-0 overflow-hidden"
      >
        <DialogDescription id={descriptionId} className="sr-only">
          {description}
        </DialogDescription>

        <header className="shrink-0 px-4 sm:px-6 pt-5 pb-3">
          <div className="mx-auto w-full max-w-2xl">
            <DialogTitle className="typography-ui-label font-medium text-foreground">
              {title}
            </DialogTitle>
            <p className="typography-meta mt-0.5 text-muted-foreground">{description}</p>
          </div>
        </header>

        <ScrollShadow
          className="flex-1 min-h-0 overflow-auto [scrollbar-gutter:stable_both-edges]"
          size={64}
          hideTopShadow
        >
          <div className="mx-auto w-full max-w-2xl px-4 sm:px-6 pb-5">{formBody}</div>
        </ScrollShadow>

        <div className="shrink-0 px-4 sm:px-6 py-3">
          <div className="mx-auto w-full max-w-2xl">{footerRow}</div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
