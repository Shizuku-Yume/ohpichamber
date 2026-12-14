import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { getIntlLocale, useI18n } from '@/lib/i18n';
import type { SessionSidebarActivityKey } from './sessionSidebarRowModel';
import { ACTIVITY_TITLE_KEY, isBuiltinActivityKey } from './sessionSidebarActivityLabels';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { TooltipLabelWithShortcut } from '@/components/ui/action-toolbar';
import { formatShortcutForDisplay, getEffectiveShortcutCombo } from '@/lib/shortcuts';
import { sessionEvents } from '@/lib/sessionEvents';
import { useUIStore } from '@/stores/useUIStore';
import { formatTimelineDate, type TimelineDay } from './timelineDates';

const ADD_BUTTON_CLASS = 'absolute inset-e-0.5 top-1/2 z-10 size-6 -translate-y-1/2 text-muted-foreground hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';

const headerButtonClass = (hasAction: boolean) => cn(
  'flex h-auto w-full justify-start gap-1 rounded-none py-1 ps-4 text-start font-normal hover:bg-transparent has-[>svg]:ps-4',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
  hasAction ? 'pe-10 has-[>svg]:pe-10' : 'pe-3.5 has-[>svg]:pe-3.5',
);

const AddProjectButton: React.FC = () => {
  const { t } = useI18n();
  const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
  const label = t('sessions.sidebar.header.actions.addProject');
  return <Tooltip>
    <TooltipTrigger asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={(event) => { event.stopPropagation(); sessionEvents.requestDirectoryDialog(); }}
        className={ADD_BUTTON_CLASS}
        aria-label={label}
      >
        <Icon name="add" className="size-4" />
      </Button>
    </TooltipTrigger>
    <TooltipContent side="top">
      <TooltipLabelWithShortcut label={label} shortcut={formatShortcutForDisplay(getEffectiveShortcutCombo('add_project', shortcutOverrides), '')} />
    </TooltipContent>
  </Tooltip>;
};

const PreviewMark: React.FC = () => {
  const { t } = useI18n();
  return <span className="ms-1 rounded-full bg-interactive-selection px-1.5 typography-micro text-interactive-selection-foreground">
    {t('sessions.sidebar.sections.previewMark')}
  </span>;
};


export const SessionSidebarActivityHeader: React.FC<{
  activityKey: SessionSidebarActivityKey;
  label?: string;
  preview?: boolean;
  loading?: boolean;
  collapsed: boolean;
  alwaysShowActions: boolean;
  onToggle: () => void;
  onNewChat: () => void;
}> = ({ activityKey, label, preview = false, loading = false, collapsed, alwaysShowActions, onToggle, onNewChat }) => {
  const { t } = useI18n();
  const chats = activityKey === 'chats';
  const timeline = activityKey === 'timeline';
  return <div className="relative group/chats -ms-2.5 -me-2">
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={onToggle}
      data-row-drag=""
      className={headerButtonClass(chats || timeline)}
      aria-expanded={!collapsed}
    >
      <span className="min-w-0 truncate typography-ui-label font-medium text-muted-foreground" dir="auto">
        {label ?? (isBuiltinActivityKey(activityKey) ? t(ACTIVITY_TITLE_KEY[activityKey]) : '')}
      </span>
      {preview ? <PreviewMark /> : null}
      <Icon
        name={collapsed ? 'arrow-right-s' : 'arrow-down-s'}
        className={cn(
          'size-3.5 text-muted-foreground',
          collapsed || alwaysShowActions ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
        )}
      />
      {loading ? <Spinner className="size-3 text-muted-foreground" aria-label={t('sessions.sidebar.group.empty.loadingSessions')} /> : null}
    </Button>
    {chats ? <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={(event) => { event.stopPropagation(); onNewChat(); }}
      className={cn(ADD_BUTTON_CLASS, alwaysShowActions ? 'opacity-100' : 'opacity-0 pointer-events-none group-hover/chats:opacity-100 group-hover/chats:pointer-events-auto group-has-[:focus-visible]/chats:opacity-100 group-has-[:focus-visible]/chats:pointer-events-auto')}
      aria-label={t('sessions.sidebar.header.actions.newSession')}
    >
      <Icon name="add" className="size-4" />
    </Button> : null}
    {timeline ? <AddProjectButton /> : null}
  </div>;
};

export const SessionSidebarCaption: React.FC<{
  label?: string;
  preview?: boolean;
  collapsed: boolean;
  alwaysShowActions: boolean;
  addsProjects: boolean;
  onToggle: () => void;
}> = ({ label, preview = false, collapsed, alwaysShowActions, addsProjects, onToggle }) => {
  const { t } = useI18n();
  return <div className="relative -ms-2.5 -me-2">
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={onToggle}
      data-row-drag=""
      className={headerButtonClass(addsProjects)}
      aria-expanded={!collapsed}
    >
      <span className="min-w-0 truncate typography-ui-label font-medium text-muted-foreground" dir="auto">
        {label ?? t('sessions.sidebar.activity.projectsTitle')}
      </span>
      {preview ? <PreviewMark /> : null}
      <Icon
        name={collapsed ? 'arrow-right-s' : 'arrow-down-s'}
        className={cn(
          'size-3.5 text-muted-foreground',
          collapsed || alwaysShowActions ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
        )}
      />
    </Button>
    {addsProjects ? <AddProjectButton /> : null}
  </div>;
};

export const SessionSidebarDateHeading: React.FC<{
  day: TimelineDay | null;
  inset: string | number;
  className?: string;
}> = ({ day, inset, className }) => {
  const { t, locale } = useI18n();
  let label: string;
  if (day === null) label = t('sessions.sidebar.timeline.noSessionsYet');
  else if (day.relation === 'today') label = t('common.date.today');
  else if (day.relation === 'yesterday') label = t('common.date.yesterday');
  else label = formatTimelineDate(day, getIntlLocale(locale));
  return <div className={cn('truncate pe-2 typography-micro font-medium text-muted-foreground', className)} style={{ paddingInlineStart: inset }}>
    {label}
  </div>;
};
