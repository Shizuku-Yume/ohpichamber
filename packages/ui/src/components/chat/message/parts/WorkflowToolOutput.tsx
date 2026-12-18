import type { JsonValue } from '@ohpichamber/agent-contract';
import * as React from 'react';
import { z } from 'zod';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { workflowRunSchema, type WorkflowRun } from '@/lib/workflows/model';
import { openWorkflowRunInPanel } from '@/lib/workflows/panel';
import { useWorkflowRun } from '@/lib/workflows/store';
import { workflowRunLook } from '../../workflows/workflowRunPresentation';
import { workflowCheckedSchema, workflowListedSchema, workflowResultSchema, workflowSavedSchema, workflowStoppedSchema } from './ohPiChamberToolEnvelope';
import { usePanelsAvailable } from './toolResultContext';
import { Actions, Field, List, ListRow, Section, type OpenActionInput } from './ToolResultParts';
import type { CanonicalToolView } from './toolView';

/** What a workflow left, as text: an answer that is not text reads as its JSON. */
const answerText = (value: JsonValue | undefined): string | undefined => {
    if (value === undefined) return undefined;
    const plain = z.string().safeParse(value);
    return plain.success ? plain.data : JSON.stringify(value, null, 2);
};

/** A run's state as the workflow card and the Workflows panel show it. */
const WorkflowRunState: React.FC<{ state: WorkflowRun['state'] }> = ({ state }) => {
    const { t } = useI18n();
    const look = workflowRunLook(state);
    return (
        <span className="inline-flex items-center gap-1" style={look.color ? { color: look.color } : undefined}>
            <Icon name={look.icon} className="size-3.5 shrink-0" />
            {t(look.labelKey)}
        </span>
    );
};

/**
 * Opens a run in the Workflows panel, where it is live; only where that panel
 * opens beside the chat. The panel shows a project's runs, so the run's own
 * folder decides which one: a session moved since keeps its old runs there.
 * A run the store does not hold yet gets no link.
 */
const useOpenWorkflowRun = (isMobile: boolean, sessionId: string, runId: string | undefined): OpenActionInput | null => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile);
    const directory = useWorkflowRun(sessionId, runId ?? '')?.directory;
    return panels && directory && runId
        ? { label: t('chat.toolPart.ohpichamber.open.workflow'), icon: 'flow-chart', onOpen: () => openWorkflowRunInPanel(directory, sessionId, runId) }
        : null;
};

export const WorkflowCheckedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = workflowCheckedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { name, description, phases } = parsed.data;
    return (
        <>
            <div className="typography-meta font-medium text-foreground break-words">{name}</div>
            {description ? <div className="typography-meta break-words text-muted-foreground">{description}</div> : null}
            {phases.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.field.phases')}>
                    <ol className="min-w-0 space-y-0.5">
                        {phases.map((phase, index) => <ListRow key={phase} primary={`${index + 1}. ${phase}`} />)}
                    </ol>
                </Section>
            ) : null}
            <Actions />
        </>
    );
};

export const WorkflowStatusBody: React.FC<{ data: unknown; isMobile: boolean }> = ({ data, isMobile }) => {
    const { t } = useI18n();
    const parsed = workflowRunSchema.safeParse(data);
    const run = parsed.success ? parsed.data : null;
    const open = useOpenWorkflowRun(isMobile, run?.parentSessionId ?? '', run?.id);
    if (!run) return null;
    const done = run.agents.filter((agent) => agent.state === 'completed').length;
    return (
        <>
            <div className="typography-meta font-medium text-foreground break-words">{run.name}</div>
            <Field label={t('chat.toolPart.ohpichamber.field.state')}><WorkflowRunState state={run.state} /></Field>
            {run.currentPhase ? <Field label={t('chat.toolPart.ohpichamber.field.phase')}>{run.currentPhase}</Field> : null}
            {run.agents.length > 0 ? (
                <Field label={t('chat.toolPart.ohpichamber.field.agents')}>{t('chat.toolPart.ohpichamber.workflow.agentsDone', { done, count: run.agents.length })}</Field>
            ) : null}
            {run.error ? <div className="typography-meta break-words" style={{ color: 'var(--status-error)' }}>{run.error}</div> : null}
            {run.resultPreview ? <div className="typography-meta line-clamp-6 whitespace-pre-wrap break-words text-foreground">{run.resultPreview}</div> : null}
            <Actions open={open} />
        </>
    );
};

export const WorkflowResultBody: React.FC<{ data: unknown; part: CanonicalToolView; isMobile: boolean }> = ({ data, part, isMobile }) => {
    const { t } = useI18n();
    const parsed = workflowResultSchema.safeParse(data);
    const open = useOpenWorkflowRun(isMobile, part.sessionID, parsed.success ? parsed.data.runId : undefined);
    if (!parsed.success) return null;
    const answer = parsed.data;
    const text = answerText('agent' in answer ? answer.agent.result : answer.result);
    const error = 'agent' in answer ? answer.agent.error : answer.error;
    return (
        <>
            {'agent' in answer ? <Field label={t('chat.toolPart.ohpichamber.field.agent')}>{answer.agent.label}</Field> : null}
            {'state' in answer ? <Field label={t('chat.toolPart.ohpichamber.field.state')}><WorkflowRunState state={answer.state} /></Field> : null}
            {error ? <div className="typography-meta break-words" style={{ color: 'var(--status-error)' }}>{error}</div> : null}
            {text ? <div className="typography-meta whitespace-pre-wrap break-words text-foreground">{text}</div> : null}
            <Actions open={open} />
        </>
    );
};

export const WorkflowListedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = workflowListedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { workflows, runs } = parsed.data;
    return (
        <>
            {workflows.length + runs.length === 0 ? <List count={0}>{null}</List> : null}
            {workflows.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.workflow.saved')}>
                    <List count={workflows.length}>
                        {workflows.map((workflow) => <ListRow key={workflow.name} primary={workflow.name} secondary={workflow.error ?? workflow.description} />)}
                    </List>
                </Section>
            ) : null}
            {runs.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.workflow.runs')}>
                    <List count={runs.length}>
                        {runs.map((run) => <ListRow key={run.runId} primary={run.name} secondary={run.state ? <WorkflowRunState state={run.state} /> : undefined} />)}
                    </List>
                </Section>
            ) : null}
            <Actions />
        </>
    );
};

export const WorkflowChangedBody: React.FC<{ data: unknown; part: CanonicalToolView; isMobile: boolean }> = ({ data, part, isMobile }) => {
    const { t } = useI18n();
    const parsed = workflowStoppedSchema.safeParse(data);
    const open = useOpenWorkflowRun(isMobile, part.sessionID, parsed.success ? parsed.data.runId : undefined);
    if (!parsed.success) return null;
    const { reused } = parsed.data;
    return (
        <>
            {reused ? <div className="typography-meta text-muted-foreground">{t('chat.toolPart.ohpichamber.workflow.reused', { count: reused })}</div> : null}
            <Actions open={open} />
        </>
    );
};

export const WorkflowSavedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = workflowSavedSchema.safeParse(data);
    if (!parsed.success) return null;
    return (
        <>
            <div className="typography-meta font-medium text-foreground break-words">{parsed.data.name}</div>
            <Field label={t('chat.toolPart.ohpichamber.field.file')}>{parsed.data.path}</Field>
            <Actions />
        </>
    );
};
