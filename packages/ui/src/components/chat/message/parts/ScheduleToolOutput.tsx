import * as React from 'react';

import { formatSchedule } from '@/components/session/scheduledTaskSchedule';
import { useI18n } from '@/lib/i18n';
import { useUIStore } from '@/stores/useUIStore';
import { scheduledSchema, scheduleListedSchema, scheduleRanSchema, type OhPiChamberCallInput } from './ohPiChamberToolEnvelope';
import { isOwnProject } from './ohPiChamberToolProject';
import { usePanelsAvailable } from './toolResultContext';
import { Actions, Field, List, ListRow, SessionLinkRow, Warning } from './ToolResultParts';

export const ScheduledBody: React.FC<{ data: unknown; call: OhPiChamberCallInput; directory: string; isMobile: boolean }> = ({ data, call, directory, isMobile }) => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile) && isOwnProject(call, directory);
    const parsed = scheduledSchema.safeParse(data);
    if (!parsed.success) return null;
    const { task } = parsed.data;
    return (
        <>
            <Field label={t('chat.toolPart.ohpichamber.field.when')}>{formatSchedule(task.schedule, t)}</Field>
            {task.enabled === false ? <Field label={t('chat.toolPart.ohpichamber.field.state')}>{t('chat.toolPart.ohpichamber.schedule.paused')}</Field> : null}
            <Actions open={panels ? { label: t('chat.toolPart.ohpichamber.open.scheduled'), icon: 'calendar-schedule', onOpen: () => useUIStore.getState().setScheduledTasksDialogOpen(true) } : null} />
        </>
    );
};

export const ScheduleListedBody: React.FC<{ data: unknown; call: OhPiChamberCallInput; directory: string; isMobile: boolean }> = ({ data, call, directory, isMobile }) => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile) && isOwnProject(call, directory);
    const parsed = scheduleListedSchema.safeParse(data);
    if (!parsed.success) return null;
    const { tasks } = parsed.data;
    return (
        <>
            <List count={tasks.length}>
                {tasks.map((task) => (
                    <ListRow
                        key={task.id}
                        primary={task.name ?? task.id}
                        secondary={[formatSchedule(task.schedule, t), task.enabled === false ? t('chat.toolPart.ohpichamber.schedule.paused') : undefined].filter(Boolean).join(' · ')}
                    />
                ))}
            </List>
            <Actions open={panels ? { label: t('chat.toolPart.ohpichamber.open.scheduled'), icon: 'calendar-schedule', onOpen: () => useUIStore.getState().setScheduledTasksDialogOpen(true) } : null} />
        </>
    );
};

export const ScheduleRanBody: React.FC<{ data: unknown }> = ({ data }) => {
    const parsed = scheduleRanSchema.safeParse(data);
    if (!parsed.success) return null;
    const { task, sessionId, directory, persistError } = parsed.data;
    return (
        <>
            <SessionLinkRow sessionId={sessionId} directory={directory} title={task.name} />
            <Warning text={persistError} />
            <Actions />
        </>
    );
};

export const ScheduleDeletedBody: React.FC<{ call: OhPiChamberCallInput; directory: string; isMobile: boolean }> = ({ call, directory, isMobile }) => {
    const { t } = useI18n();
    const panels = usePanelsAvailable(isMobile) && isOwnProject(call, directory);
    return <Actions open={panels ? { label: t('chat.toolPart.ohpichamber.open.scheduled'), icon: 'calendar-schedule', onOpen: () => useUIStore.getState().setScheduledTasksDialogOpen(true) } : null} />;
};
