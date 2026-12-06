import React from 'react';
import { DraftProjectName } from '@/components/chat/DraftProjectName';

const PROJECT_PLACEHOLDER = '{project}';

export const renderDraftTitle = (template: string, projectLabel: string | null): React.ReactNode => {
    if (!projectLabel) return template;
    const projectIndex = template.indexOf(PROJECT_PLACEHOLDER);
    if (projectIndex === -1) return template;

    return (
        <>
            {template.slice(0, projectIndex)}
            <DraftProjectName
                label={projectLabel}
                trailingText={template.slice(projectIndex + PROJECT_PLACEHOLDER.length)}
            />
        </>
    );
};
