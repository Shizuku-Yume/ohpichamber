import { secretRowView } from './ohPiChamberToolEnvelope';
import { formatModelRef } from '@ohpichamber/agent-contract';
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { UsageProgressBar } from '@/components/sections/usage/UsageProgressBar';
import type { JsonValue } from '@ohpichamber/agent-contract';
import type { CanonicalToolView } from './toolView';
import { useI18n } from '@/lib/i18n';
import { formatQuotaResetLabel, formatQuotaRowValue, formatWindowLabel } from '@/lib/quota';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { useUIStore } from '@/stores/useUIStore';
import {
    browserResizedSchema,
    browserInspectedSchema,
    browserNavigatedSchema,
    browserScrolledSchema,
    browserSelectedSchema,
    browserTypedSchema,
    browserClickedSchema,
    browserSnapshotSchema,
    fileOpenedSchema,
    workNamedSchema,
    knowledgeListedSchema,
    knowledgeSavedSchema,
    modelPreferencesSchema,
    modelsFoundSchema,
    pageOpenedSchema,
    projectsListedSchema,
    screenshotSchema,
    tightestWindow,
    readOhPiChamberCallInput,
    usageSchema,
    actionsListedSchema,
    actionRunSchema,
    actionLogsSchema,
    actionStoppedSchema,
    type OhPiChamberCallInput,
    type OhPiChamberEnvelope,
} from './ohPiChamberToolEnvelope';
import { isOwnProject } from './ohPiChamberToolProject';
import { ScheduleDeletedBody, ScheduleListedBody, ScheduleRanBody, ScheduledBody } from './ScheduleToolOutput';
import { DispatchedBody, LinkedBody, MovedBody, SessionMessagesBody, SessionStatusBody, SessionsListedBody } from './SessionToolOutput';
import { WorkflowChangedBody, WorkflowCheckedBody, WorkflowListedBody, WorkflowResultBody, WorkflowSavedBody, WorkflowStatusBody } from './WorkflowToolOutput';
import { PrWatchedBody, WaitListedBody, WaitStartedBody } from './WaitToolOutput';
import { GeneratedImages } from './GeneratedImages';
import { RawToggleContext, usePanelsAvailable } from './toolResultContext';
import { Actions, Field, List, ListRow, Section, Warning, WebLinkRow } from './ToolResultParts';
import type { ToolPopupContent } from '../types';

const openKnowledge = (directory: string, tab: 'todos' | 'notes' | 'plans') => {
    const store = useUIStore.getState();
    store.setProjectContextTab(tab);
    store.openContextPanelTab(directory, { mode: 'notes' });
};

const KnowledgeSavedBody: React.FC<{ data: unknown; call: OhPiChamberCallInput; directory: string; isMobile: boolean }> = ({ data, call, directory, isMobile }) => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile);
    const parsed = knowledgeSavedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { todo, note, plan, warning } = parsed.data;
    const ownProject = isOwnProject(call, directory);
    const tab = todo ? 'todos' : plan ? 'plans' : 'notes';
    const open = () => {
        const store = useUIStore.getState();
        store.setProjectContextTab(tab);
        store.openContextPanelTab(directory, { mode: 'notes' });
    };
    return (
        <>
            {todo?.text ? (
                <div className="flex min-w-0 items-start gap-2 typography-meta text-foreground">
                    <Icon name={todo.completed ? 'checkbox-circle' : 'checkbox-blank-circle'} className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-words">{todo.text}</span>
                </div>
            ) : null}
            {note?.body ? <div className="typography-meta whitespace-pre-wrap break-words text-foreground">{note.body}</div> : null}
            {plan?.path ? <Field label={t('chat.toolPart.ohpichamber.field.file')}>{plan.path}</Field> : null}
            <Warning text={warning} />
            <Actions open={panels && ownProject && directory ? { label: t('chat.toolPart.ohpichamber.open.knowledge'), icon: 'sticky-note', onOpen: open } : null} />
        </>
    );
};

const NotifiedBody: React.FC<{ call: OhPiChamberCallInput }> = ({ call }) => {
    const { title, body } = call;
    if (!title && !body) return <Actions />;
    return (
        <>
            <div className="min-w-0 typography-meta">
                {title ? <div className="font-medium text-foreground break-words">{title}</div> : null}
                {body ? <div className="whitespace-pre-wrap break-words text-muted-foreground">{body}</div> : null}
            </div>
            <Actions />
        </>
    );
};

const UsageBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const displayMode = useQuotaStore((state) => state.displayMode);
    const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
    const parsed = usageSchema.safeParse(data);
    if (!parsed.success) return null;
    if (parsed.data.providers.length === 0) {
        return (
            <>
                <List count={0}>{null}</List>
                <Actions />
            </>
        );
    }
    return (
        <>
            <div className="grid grid-cols-[minmax(0,7rem)_minmax(3rem,1fr)_auto_minmax(0,12rem)] items-center gap-x-3 gap-y-2 typography-meta">
                {parsed.data.providers.map((provider) => {
                    const name = provider.providerName ?? provider.providerId;
                    const tightest = provider.ok ? tightestWindow(provider) : null;
                    if (!tightest) {
                        return (
                            <React.Fragment key={provider.providerId}>
                                <span className="truncate text-foreground">{name}</span>
                                <span className="col-span-3 truncate text-muted-foreground" title={provider.error}>
                                    {provider.ok ? t('chat.toolPart.ohpichamber.usage.noLimit') : provider.error ?? t('chat.toolPart.ohpichamber.usage.failed')}
                                </span>
                            </React.Fragment>
                        );
                    }
                    const { key, window } = tightest;
                    const percent = displayMode === 'remaining' ? window.remainingPercent : window.usedPercent;
                    const reset = formatQuotaResetLabel(window.resetAt, window.resetAfterFormatted ?? window.resetAtFormatted, timeFormatPreference, provider.providerId);
                    const caption = [formatWindowLabel(key), reset ? t('settings.usage.card.resetsAt', { time: reset }) : undefined].filter(Boolean).join(' · ');
                    return (
                        <React.Fragment key={provider.providerId}>
                            <span className="truncate text-foreground">{name}</span>
                            {percent === null ? <span aria-hidden className="h-1.5" /> : <UsageProgressBar percent={percent} tonePercent={window.usedPercent} className="h-1.5" />}
                            <span className="text-end tabular-nums text-foreground">
                                {formatQuotaRowValue(window, percent, t)}
                            </span>
                            <span className="truncate text-muted-foreground" title={caption}>{reset}</span>
                        </React.Fragment>
                    );
                })}
            </div>
            <Actions />
        </>
    );
};

const ProjectsListedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = projectsListedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { projects } = parsed.data;
    return (
        <>
            <List count={projects.length}>
                {projects.map((project) => (
                    <ListRow key={project.id} primary={project.label ?? project.path ?? project.id} secondary={project.label ? project.path : undefined} />
                ))}
            </List>
            <Actions />
        </>
    );
};

const modelLabel = (model: { providerID: string; modelID: string }) => formatModelRef({ providerId: model.providerID, modelId: model.modelID });

const ModelPreferencesBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = modelPreferencesSchema.safeParse(data);
    if (!parsed.success) return null;
    const { defaultModel, defaultVariant, favoriteModels, recentModels } = parsed.data;
    const defaults = [defaultModel, defaultVariant].filter(Boolean).join(' · ');
    return (
        <>
            {defaults ? <Field label={t('chat.toolPart.ohpichamber.field.defaultModel')}>{defaults}</Field> : null}
            {favoriteModels.length > 0 ? <Field label={t('chat.toolPart.ohpichamber.field.favorites')}>{favoriteModels.map(modelLabel).join(', ')}</Field> : null}
            {recentModels.length > 0 ? <Field label={t('chat.toolPart.ohpichamber.field.recent')}>{recentModels.map(modelLabel).join(', ')}</Field> : null}
            <Actions />
        </>
    );
};

const ModelsFoundBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = modelsFoundSchema.safeParse(data);
    if (!parsed.success) return null;
    const { models, total, next } = parsed.data;
    // A later page of the search: what is left counts from where the next page starts.
    const more = total === undefined || next === undefined ? undefined : next === null ? 0 : total - next;
    return (
        <>
            <List count={models.length} more={more}>
                {models.map((model) => (
                    <ListRow key={model.id} primary={model.name ?? model.id} secondary={model.provider} title={model.id} />
                ))}
            </List>
            <Actions />
        </>
    );
};

const KnowledgeListedBody: React.FC<{ data: unknown; call: OhPiChamberCallInput; directory: string; isMobile: boolean }> = ({ data, call, directory, isMobile }) => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile);
    const parsed = knowledgeListedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { todos, notes, plans } = parsed.data;
    const ownProject = isOwnProject(call, directory);
    const open = () => {
        const store = useUIStore.getState();
        store.setProjectContextTab(todos.length > 0 ? 'todos' : plans.length > 0 ? 'plans' : 'notes');
        store.openContextPanelTab(directory, { mode: 'notes' });
    };
    const empty = todos.length + notes.length + plans.length === 0;
    return (
        <>
            {empty ? <List count={0}>{null}</List> : null}
            {todos.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.knowledge.todos')}>
                    <List count={todos.length}>
                        {todos.map((todo) => (
                            <ListRow
                                key={todo.id}
                                icon={<Icon name={todo.completed ? 'checkbox-circle' : 'checkbox-blank-circle'} className="size-3.5 shrink-0 text-muted-foreground" />}
                                primary={todo.text ?? ''}
                                title={todo.text}
                            />
                        ))}
                    </List>
                </Section>
            ) : null}
            {notes.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.knowledge.notes')}>
                    <List count={notes.length}>
                        {notes.map((note) => <ListRow key={note.id} primary={note.body?.split('\n')[0] ?? ''} title={note.body} />)}
                    </List>
                </Section>
            ) : null}
            {plans.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.knowledge.plans')}>
                    <List count={plans.length}>
                        {plans.map((plan) => (
                            <ListRow
                                key={plan.id}
                                primary={plan.title ?? plan.path ?? plan.id}
                                secondary={plan.progress && plan.progress.total > 0 ? `${plan.progress.done}/${plan.progress.total}` : undefined}
                                title={plan.path}
                            />
                        ))}
                    </List>
                </Section>
            ) : null}
            <Actions open={panels && ownProject && directory ? { label: t('chat.toolPart.ohpichamber.open.knowledge'), icon: 'sticky-note', onOpen: open } : null} />
        </>
    );
};

/** The page a browser action worked on. */
const PageLink: React.FC<{ url: string; title: string | undefined }> = ({ url, title }) => (
    <WebLinkRow url={url} icon="global" primary={title || url} secondary={title ? url : undefined} />
);

const PageOpenedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = pageOpenedSchema.safeParse(data);
    if (!parsed.success) return null;
    return (
        <>
            <PageLink url={parsed.data.url} title={parsed.data.title} />
            <Actions />
        </>
    );
};

const ScreenshotBody: React.FC<{ data: unknown; part: CanonicalToolView; onShowPopup?: (content: ToolPopupContent) => void }> = ({ data, part, onShowPopup }) => {
    const parsed = screenshotSchema.safeParse(data);
    if (!parsed.success) return null;
    const { path, url, title } = parsed.data;
    return (
        <>
            {url ? <PageLink url={url} title={title} /> : null}
            <GeneratedImages part={part} paths={[path]} onShowPopup={onShowPopup} />
            <Actions />
        </>
    );
};

const KnowledgeTouchedBody: React.FC<{ call: OhPiChamberCallInput; directory: string; isMobile: boolean; tab: 'todos' | 'notes' | 'plans' }> = ({ call, directory, isMobile, tab }) => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile) && isOwnProject(call, directory);
    return <Actions open={panels && directory ? { label: t('chat.toolPart.ohpichamber.open.knowledge'), icon: 'sticky-note', onOpen: () => openKnowledge(directory, tab) } : null} />;
};

const WorkNamedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = workNamedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { title, branch, named } = parsed.data;
    return (
        <>
            {title ? <Field label={t('chat.toolPart.ohpichamber.field.title')}>{title}</Field> : null}
            {branch ? <Field label={t('chat.toolPart.ohpichamber.field.branch')}>{branch}</Field> : null}
            {/* The task kept the name it had: the user's own, or the session's title. */}
            {!named ? <div className="typography-meta text-muted-foreground">{t('chat.toolPart.ohpichamber.work.kept')}</div> : null}
            <Actions />
        </>
    );
};

const FileOpenedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = fileOpenedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { path } = parsed.data;
    return (
        <>
            <ul><ListRow icon={<Icon name="file-text" className="size-3.5 shrink-0 text-muted-foreground" />} primary={path.split(/[\\/]/).pop() ?? path} secondary={path} title={path} /></ul>
            <Actions />
        </>
    );
};

const viewportText = (viewport: { width: number | null; height: number | null } | undefined, fill: string): string | undefined => {
    if (!viewport) return undefined;
    return viewport.width && viewport.height ? `${viewport.width} \u00d7 ${viewport.height}` : fill;
};

const BrowserSnapshotBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = browserSnapshotSchema.safeParse(data);
    if (!parsed.success) return null;
    const { url, title, elements, viewport, consoleProblems } = parsed.data;
    const size = viewportText(viewport, t('chat.toolPart.ohpichamber.browser.viewportFill'));
    return (
        <>
            {url ? <PageLink url={url} title={title} /> : null}
            {size ? <Field label={t('chat.toolPart.ohpichamber.field.viewport')}>{size}</Field> : null}
            <Field label={t('chat.toolPart.ohpichamber.field.elements')}>{elements.length}</Field>
            {consoleProblems && consoleProblems.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.browser.console')}>
                    {consoleProblems.map((problem, index) => (
                        <div
                            key={index}
                            className="typography-meta break-words"
                            style={{ color: problem.level === 'error' ? 'var(--status-error)' : 'var(--status-warning)' }}
                        >
                            {problem.message}
                        </div>
                    ))}
                </Section>
            ) : null}
            <Actions />
        </>
    );
};

/** A browser action on one element: what it acted on, then the page it left. */
const BrowserElementBody: React.FC<{ label: string; target: string | undefined; url: string | undefined }> = ({ label, target, url }) => (
    <>
        {target ? <Field label={label}>{target}</Field> : null}
        {url ? <PageLink url={url} title={undefined} /> : null}
        <Actions />
    </>
);

const BrowserScrolledBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = browserScrolledSchema.safeParse(data);
    if (!parsed.success) return null;
    const { scrollY, maxScrollY, atTop, atBottom } = parsed.data;
    const position = atTop ? t('chat.toolPart.ohpichamber.browser.atTop')
        : atBottom ? t('chat.toolPart.ohpichamber.browser.atBottom')
            : t('chat.toolPart.ohpichamber.browser.scrollPosition', { position: Math.round(scrollY), max: Math.round(maxScrollY) });
    return (
        <>
            <Field label={t('chat.toolPart.ohpichamber.field.position')}>{position}</Field>
            <Actions />
        </>
    );
};

const BrowserInspectedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = browserInspectedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { selector, tag, label, styles } = parsed.data;
    const entries = Object.entries(styles);
    return (
        <>
            <Field label={t('chat.toolPart.ohpichamber.field.element')}>{[tag, label].filter(Boolean).join(' · ') || selector}</Field>
            <Field label={t('chat.toolPart.ohpichamber.field.selector')}><code className="typography-code break-all">{selector}</code></Field>
            {entries.length > 0 ? (
                <Section label={t('chat.toolPart.ohpichamber.browser.styles')}>
                    <ul className="min-w-0 space-y-0.5">
                        {entries.map(([property, value]) => <ListRow key={property} primary={property} secondary={value} />)}
                    </ul>
                </Section>
            ) : null}
            <Actions />
        </>
    );
};

const actionRunOwner = (startedBy: string | undefined, t: ReturnType<typeof useI18n>['t']): string | undefined => {
    if (startedBy === 'you') return t('chat.toolPart.ohpichamber.actions.owner.you');
    if (startedBy === 'the user') return t('chat.toolPart.ohpichamber.actions.owner.user');
    if (startedBy === 'another session') return t('chat.toolPart.ohpichamber.actions.owner.otherSession');
    return undefined;
};

const ActionsListedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = actionsListedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { actions } = parsed.data;
    return (
        <>
            <List count={actions.length}>
                {actions.map((action) => {
                    const running = action.run?.status === 'running';
                    const owner = actionRunOwner(action.run?.startedBy, t);
                    const state = running
                        ? owner ? t('chat.toolPart.ohpichamber.actions.runningBy', { owner }) : t('chat.toolPart.ohpichamber.actions.running')
                        : undefined;
                    return (
                        <ListRow
                            key={action.id}
                            primary={action.name ?? action.id}
                            secondary={[state, action.directory].filter(Boolean).join(' · ') || undefined}
                        />
                    );
                })}
            </List>
            <Actions />
        </>
    );
};

const ActionRanBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = actionRunSchema.safeParse(data);
    if (!parsed.success) return null;
    const run = parsed.data;
    return (
        <>
            {run.started
                ? <div className="typography-meta">{t('chat.toolPart.ohpichamber.actions.started', { name: run.id ?? '' })}</div>
                : (
                    <div className="typography-meta">
                        {t('chat.toolPart.ohpichamber.actions.alreadyRunning', { owner: actionRunOwner(run.startedBy, t) ?? run.startedBy ?? '' })}
                    </div>
                )}
            {run.directory ? <Field label={t('chat.toolPart.ohpichamber.field.folder')}>{run.directory}</Field> : null}
            {run.url ? <WebLinkRow url={run.url} icon="global" primary={run.url} /> : null}
            <Actions />
        </>
    );
};

const ActionLogsBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = actionLogsSchema.safeParse(data);
    if (!parsed.success) return null;
    const logs = parsed.data;
    const state = [
        logs.status,
        logs.exitCode !== null && logs.exitCode !== undefined ? t('chat.toolPart.ohpichamber.actions.exitCode', { code: logs.exitCode }) : undefined,
        actionRunOwner(logs.startedBy, t),
    ].filter(Boolean).join(' · ');
    return (
        <>
            {state ? <Field label={t('chat.toolPart.ohpichamber.field.state')}>{state}</Field> : null}
            {logs.text ? <pre className="whitespace-pre-wrap break-words typography-meta">{logs.text}</pre> : null}
            {logs.truncated ? <div className="typography-meta text-muted-foreground">{t('chat.toolPart.ohpichamber.actions.truncated')}</div> : null}
            <Actions />
        </>
    );
};

const ActionStoppedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const parsed = actionStoppedSchema.safeParse(data);
    if (!parsed.success) return null;
    const result = parsed.data;
    return (
        <>
            <div className="typography-meta">
                {result.stopped
                    ? t('chat.toolPart.ohpichamber.actions.stopped', { name: result.id ?? '' })
                    : (result.note ?? t('chat.toolPart.ohpichamber.actions.notRunning', { name: result.id ?? '' }))}
            </div>
            <Actions />
        </>
    );
};

/**
 * What one of OhPiChamber's own tools did, in its own terms: the pull
 * request it linked, the session it started, the note it saved. `null`
 * for an action without its own view, and for an answer this view cannot
 * read, so the row falls back to the plain output.
 */
export const OhPiChamberToolOutput: React.FC<{
    envelope: OhPiChamberEnvelope;
    part: CanonicalToolView;
    input: Record<string, JsonValue> | undefined;
    directory: string;
    isMobile: boolean;
    onShowPopup?: (content: ToolPopupContent) => void;
    /** The switch to the raw answer; every view ends its actions row with it. */
    rawToggle: React.ReactNode;
}> = ({ envelope, part, input, directory, isMobile, onShowPopup, rawToggle }) => (
    <RawToggleContext.Provider value={rawToggle}>
        <OhPiChamberView envelope={envelope} part={part} input={input} directory={directory} isMobile={isMobile} onShowPopup={onShowPopup} />
    </RawToggleContext.Provider>
);

const OhPiChamberView: React.FC<{
    envelope: OhPiChamberEnvelope;
    part: CanonicalToolView;
    input: Record<string, JsonValue> | undefined;
    directory: string;
    isMobile: boolean;
    onShowPopup?: (content: ToolPopupContent) => void;
}> = ({ envelope, part, input, directory, isMobile, onShowPopup }) => {
    const { t } = useI18n();
    const { data, action } = envelope;
    const rawToggle = React.useContext(RawToggleContext);
    const call = readOhPiChamberCallInput(input);
    switch (action) {
        case 'secret.run': {
            const row = secretRowView(envelope);
            return row ? (
                <div className="space-y-2">
                    <div className="typography-meta">{t(row.key, { code: row.code ?? 0 })}</div>
                    {row.output ? <pre className="whitespace-pre-wrap break-words typography-meta">{row.output}</pre> : null}
                    {row.notSaved?.length ? <Warning text={t('chat.toolPart.ohpichamber.secretRun.notSaved', { names: row.notSaved.join(', ') })} /> : null}
                    {rawToggle}
                </div>
            ) : null;
        }
        case 'projects.list': return <ProjectsListedBody data={data} />;
        case 'session.list': return <SessionsListedBody data={data} />;
        case 'models.list': return <ModelPreferencesBody data={data} />;
        case 'models.search': return <ModelsFoundBody data={data} />;
        case 'knowledge.list': return <KnowledgeListedBody data={data} call={call} directory={directory} isMobile={isMobile} />;
        case 'schedule.list': return <ScheduleListedBody data={data} call={call} directory={directory} isMobile={isMobile} />;
        case 'browser.open': return <PageOpenedBody data={data} />;
        case 'browser.capture': return <ScreenshotBody data={data} part={part} onShowPopup={onShowPopup} />;
        case 'knowledge.show': return <KnowledgeTouchedBody call={call} directory={directory} isMobile={isMobile} tab="plans" />;
        case 'knowledge.delete': return <KnowledgeTouchedBody call={call} directory={directory} isMobile={isMobile} tab={call.kind === 'note' ? 'notes' : call.kind === 'plan' ? 'plans' : 'todos'} />;
        case 'session.status': return <SessionStatusBody data={data} />;
        case 'session.messages': return <SessionMessagesBody data={data} />;
        case 'pr.watch': return <PrWatchedBody data={data} />;
        case 'wait.start': return <WaitStartedBody data={data} />;
        case 'wait.list': return <WaitListedBody data={data} />;
        case 'wait.stop':
        case 'pr.unwatch':
        case 'browser.close': return <Actions />;
        case 'work.name': return <WorkNamedBody data={data} />;
        case 'file.open': return <FileOpenedBody data={data} />;
        case 'schedule.run': return <ScheduleRanBody data={data} />;
        case 'schedule.delete': return <ScheduleDeletedBody call={call} directory={directory} isMobile={isMobile} />;
        case 'schedule.toggle': return <ScheduledBody data={data} call={call} directory={directory} isMobile={isMobile} />;
        case 'browser.snapshot': return <BrowserSnapshotBody data={data} />;
        case 'browser.click': {
            const parsed = browserClickedSchema.safeParse(data);
            return parsed.success ? <BrowserElementBody label={t('chat.toolPart.ohpichamber.field.clicked')} target={parsed.data.label ?? parsed.data.clicked} url={parsed.data.url} /> : null;
        }
        case 'browser.type': {
            const parsed = browserTypedSchema.safeParse(data);
            return parsed.success ? <BrowserElementBody label={t('chat.toolPart.ohpichamber.field.typedInto')} target={parsed.data.selector} url={parsed.data.url} /> : null;
        }
        case 'browser.select': {
            const parsed = browserSelectedSchema.safeParse(data);
            return parsed.success ? <BrowserElementBody label={t('chat.toolPart.ohpichamber.field.selected')} target={parsed.data.label ?? parsed.data.value} url={parsed.data.url} /> : null;
        }
        case 'browser.scroll': return <BrowserScrolledBody data={data} />;
        case 'browser.back':
        case 'browser.forward': {
            const parsed = browserNavigatedSchema.safeParse(data);
            return parsed.success ? <BrowserElementBody label={t('chat.toolPart.ohpichamber.field.page')} target={parsed.data.title || undefined} url={undefined} /> : null;
        }
        case 'browser.inspect': return <BrowserInspectedBody data={data} />;
        case 'workflow.check': return <WorkflowCheckedBody data={data} />;
        case 'workflow.status': return <WorkflowStatusBody data={data} isMobile={isMobile} />;
        case 'workflow.result': return <WorkflowResultBody data={data} part={part} isMobile={isMobile} />;
        case 'workflow.list': return <WorkflowListedBody data={data} />;
        case 'workflow.stop':
        case 'workflow.resume': return <WorkflowChangedBody data={data} part={part} isMobile={isMobile} />;
        case 'workflow.save': return <WorkflowSavedBody data={data} />;
        case 'browser.resize': {
            const parsed = browserResizedSchema.safeParse(data);
            return parsed.success ? <BrowserElementBody label={t('chat.toolPart.ohpichamber.field.viewport')} target={viewportText(parsed.data.viewport, t('chat.toolPart.ohpichamber.browser.viewportFill'))} url={undefined} /> : null;
        }
        case 'session.link': return <LinkedBody data={data} />;
        case 'session.create':
        case 'session.send':
        case 'session.fork':
        case 'session.markDone':
        case 'session.track': return <DispatchedBody data={data} />;
        case 'session.moveToWorktree': return <MovedBody data={data} call={call} />;
        case 'knowledge.save': return <KnowledgeSavedBody data={data} call={call} directory={directory} isMobile={isMobile} />;
        case 'schedule.create':
        case 'schedule.update': return <ScheduledBody data={data} call={call} directory={directory} isMobile={isMobile} />;
        case 'notify.send': return <NotifiedBody call={call} />;
        case 'usage.read': return <UsageBody data={data} />;
        case 'actions.list': return <ActionsListedBody data={data} />;
        case 'actions.run': return <ActionRanBody data={data} />;
        case 'actions.logs': return <ActionLogsBody data={data} />;
        case 'actions.stop': return <ActionStoppedBody data={data} />;
        default: return null;
    }
};
