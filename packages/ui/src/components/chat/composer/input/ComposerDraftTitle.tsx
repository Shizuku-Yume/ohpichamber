import React from 'react';
import { DraftProjectName } from '@/components/chat/DraftProjectName';
import { shortcutRegistry } from '@/lib/shortcuts';

const PROJECT_PLACEHOLDER = '{project}';

const projectPickerTrigger = (text: string) => (
    <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => shortcutRegistry.invoke('open_draft_project_picker')}
        className="cursor-pointer rounded-sm whitespace-pre-wrap hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
    >
        {text}
    </button>
);

export const renderDraftTitle = (template: string, projectLabel: string | null): React.ReactNode => {
    const projectIndex = template.indexOf(PROJECT_PLACEHOLDER);
    if (!projectLabel || projectIndex === -1) return projectPickerTrigger(template);

    const before = template.slice(0, projectIndex);
    const after = template.slice(projectIndex + PROJECT_PLACEHOLDER.length);
    const triggerAfter = after.trim().length > before.trim().length && /[\p{L}\p{N}]/u.test(after);
    return (
        <>
            {triggerAfter || !before.trim() ? before : projectPickerTrigger(before)}
            <DraftProjectName
                label={projectLabel}
                trailingText={after}
                renderWords={triggerAfter ? projectPickerTrigger : undefined}
            />
        </>
    );
};
