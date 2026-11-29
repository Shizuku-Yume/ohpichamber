import React from 'react';
import { renderDraftTitle } from '../composer/input/ComposerDraftTitle';
import { DraftPresetChips } from '../DraftPresetChips';
import { useInputStore } from '@/sync/input-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { cn, formatDirectoryName } from '@/lib/utils';
import { useDraftHeading } from '../useDraftHeading';

const getProjectDisplayLabel = (project: { label?: string; path: string }): string => {
    const label = project.label?.trim();
    return label || formatDirectoryName(project.path);
};


export const DraftWelcome: React.FC<{ exiting?: boolean }> = ({ exiting = false }) => {
    const draftTarget = useSessionUIStore((state) => state.newSessionDraft.target);
    const selectedProjectId = useSessionUIStore((state) => state.newSessionDraft.selectedProjectId ?? null);
    const projectLabel = useProjectsStore(React.useCallback((state) => {
        if (draftTarget === 'chat') return null;
        const projectId = selectedProjectId ?? state.activeProjectId;
        const project = (projectId
            ? state.projects.find((candidate) => candidate.id === projectId)
            : null) ?? state.projects[0] ?? null;
        return project ? getProjectDisplayLabel(project) : null;
    }, [draftTarget, selectedProjectId]));
    const draftHeading = useDraftHeading(projectLabel, 'template');

    return (
        <div className={cn(
            'oc-draft-center flex min-h-0 flex-1 flex-col overflow-y-auto px-6 text-center transition-opacity duration-[120ms] ease-out motion-reduce:transition-none',
            exiting && 'pointer-events-none opacity-0',
        )}>
            <div className="my-auto flex w-full shrink-0 flex-col items-center py-6">
                <h1 className="w-full wrap-anywhere text-balance text-3xl font-normal tracking-tight text-foreground">
                    {renderDraftTitle(draftHeading, projectLabel)}
                </h1>
                <DraftPresetChips
                    onSubmit={(starter) => useInputStore.getState().requestPresetSubmit(starter.submitText, starter.ref.type)}
                    className="oc-draft-starters mt-8 max-w-md"
                />
            </div>
        </div>
    );
};
