import { formatModelRef } from '@ohpichamber/agent-contract';
import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { useChatColumnActions } from '../../chatColumnSession';
import { dispatchedSchema, linkedSchema, movedSchema, sessionMessagesSchema, sessionStatusSchema, sessionsListedSchema, type OhPiChamberCallInput } from './ohPiChamberToolEnvelope';
import { Actions, Field, List, SessionLinkRow, WebLinkRow } from './ToolResultParts';

export const LinkedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = linkedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { linked } = parsed.data;
    const repository = linked.id?.includes('#') ? linked.id.slice(0, linked.id.indexOf('#')) : undefined;
    const label = [linked.number ? `#${linked.number}` : undefined, linked.title].filter(Boolean).join(' ');
    return (
        <>
            <WebLinkRow url={linked.url} icon={linked.kind === 'issue' ? 'record-circle' : 'git-pull-request'} primary={label || linked.url} secondary={repository} />
            <Actions />
        </>
    );
};

export const DispatchedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = dispatchedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { sessionId, directory, title, model, agent } = parsed.data;
    const modelLabel = [model ? formatModelRef({ providerId: model.providerID, modelId: model.modelID }) || undefined : undefined, agent].filter(Boolean).join(' · ');
    return (
        <>
            <SessionLinkRow sessionId={sessionId} directory={directory} title={title} secondary={modelLabel || undefined} />
            <Actions />
        </>
    );
};

export const MovedBody: React.FC<{ data: unknown; call: OhPiChamberCallInput }> = ({ data, call }) => {
    const { t } = useI18n();
    const parsed = movedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { worktree, directory } = parsed.data;
    const carried = call.carry ?? [];
    return (
        <>
            {worktree?.branch ? <Field label={t('chat.toolPart.ohpichamber.field.branch')}>{worktree.branch}</Field> : null}
            {worktree?.path ?? directory ? <Field label={t('chat.toolPart.ohpichamber.field.folder')}>{worktree?.path ?? directory}</Field> : null}
            {carried.length > 0 ? <Field label={t('chat.toolPart.ohpichamber.field.carried')}>{carried.join(', ')}</Field> : null}
            <Actions />
        </>
    );
};

export const SessionsListedBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = sessionsListedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { sessions } = parsed.data;
    return (
        <>
            <List count={sessions.length}>
                {sessions.map((session) => {
                    const { directory } = session;
                    return (
                        <li key={session.id} className="min-w-0">
                            <SessionLinkRow
                                sessionId={session.id}
                                directory={directory}
                                title={session.title}
                                secondary={directory?.split(/[\\/]/).filter(Boolean).pop()}
                                child={Boolean(session.parentID)}
                            />
                        </li>
                    );
                })}
            </List>
            <Actions />
        </>
    );
};

const SESSION_STATE_KEYS = {
    idle: 'chat.toolPart.ohpichamber.session.state.idle',
    busy: 'chat.toolPart.ohpichamber.session.state.busy',
    waiting: 'chat.toolPart.ohpichamber.session.state.waiting',
} as const;

export const SessionStatusBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const { openSession } = useChatColumnActions();
    const parsed = sessionStatusSchema.safeParse(data);
    if (!parsed.success) return null;
    const { sessionId, directory, sessionStatus } = parsed.data;
    return (
        <>
            <Field label={t('chat.toolPart.ohpichamber.field.state')}>{t(SESSION_STATE_KEYS[sessionStatus.type])}</Field>
            <Actions open={directory ? { label: t('chat.toolPart.ohpichamber.open.session'), icon: 'chat-3', onOpen: () => openSession(sessionId, directory) } : null} />
        </>
    );
};

/** The messages the agent read from another session, oldest first, each shortened to a few lines. */
export const SessionMessagesBody: React.FC<{ data: unknown }> = ({ data }) => {
    const { t } = useI18n();
    const { openSession } = useChatColumnActions();
    const parsed = sessionMessagesSchema.safeParse(data);
    if (!parsed.success) return null;
    const { sessionId, directory, messages } = parsed.data;
    return (
        <>
            {messages.length === 0 ? <List count={0}>{null}</List> : (
                <div className="min-w-0 space-y-2">
                    {messages.map((message) => (
                        <div key={message.id} className="min-w-0 space-y-0.5">
                            <div className="flex min-w-0 items-center gap-1.5 typography-micro text-muted-foreground">
                                <Icon name={message.role === 'user' ? 'user-3' : 'robot-2'} className="size-3 shrink-0" />
                                <span className="truncate">
                                    {[message.role === 'user' ? t('chat.toolPart.ohpichamber.session.role.user') : t('chat.toolPart.ohpichamber.session.role.assistant'), message.model].filter(Boolean).join(' · ')}
                                </span>
                            </div>
                            <div className="typography-meta line-clamp-4 whitespace-pre-wrap break-words text-foreground" title={message.text}>{message.text}</div>
                        </div>
                    ))}
                </div>
            )}
            <Actions open={directory ? { label: t('chat.toolPart.ohpichamber.open.session'), icon: 'chat-3', onOpen: () => openSession(sessionId, directory) } : null} />
        </>
    );
};
