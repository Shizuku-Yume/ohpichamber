import { formatShortcutForDisplay } from '@/lib/shortcuts/bindings';
import { getEffectiveShortcutCombo } from '@/lib/shortcuts/schema';
import { sessionEvents } from '@/lib/sessionEvents';
import { useUIStore } from '@/stores/useUIStore';
import { GlassRedrawGuard } from '@/components/ui/glass-redraw-guard';
import { DraftsHerePicker } from './DraftsHerePicker';
/**
 * Where a new session will run: the project and the directory within it.
 *
 * Desktop uses searchable project and branch/worktree popups; mobile uses bottom sheets, because a native select over a
 * keyboard-resized viewport is unusable. Both render the same options from
 * the same hook, and both offer creating a worktree inline so the user does
 * not have to leave the draft to make one.
 */

import { DraftFolderTarget } from './DraftFolderTarget';
import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Input } from '@/components/ui/input';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Popover } from '@base-ui/react/popover';
import { cn } from '@/lib/utils';
import { dropdownMenuPopupClass } from '@/components/ui/dropdown-menu.styles';
import {
    Command,
    CommandInput,
    CommandItem,
    CommandList,
} from '@/components/ui/command';
import { handleDropdownNavigationKey } from '@/components/ui/dropdown-navigation';
import { isIMECompositionEvent } from '@/lib/ime';
import { useI18n } from '@/lib/i18n';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import { PROJECT_COLOR_MAP, PROJECT_ICON_MAP, ProjectIconImage } from '@/lib/projectMeta';
import { createWorktreeDraft } from '@/lib/worktreeSessionCreator';
import { shortcutRegistry } from '@/lib/shortcuts';
import { useKeybind } from '@/hooks/useKeybind';
import type { Theme } from '@/types/theme';
import { findIntegrateCheckout } from '@/lib/worktrees/integrateCheckouts';
import { normalizePath } from '../attachments/filePaths';
import { getProjectDisplayLabel, type DraftTargetProject } from '../state/useDraftTarget';

const ADD_PROJECT_ITEM = '__add_project__';

interface BranchOption {
    value: string;
    label: string;
    pending?: boolean;
}

export interface DraftTargetProps {
    projects: readonly DraftTargetProject[];
    selectedProject: DraftTargetProject;
    selectedDirectory: string | null;
    selectedBranchLabel: string | null;
    selectedBranchIsKnown: boolean;
    hasUncommittedChanges: boolean;
    projectRootBranchOption: BranchOption | null;
    worktreeBranchOptions: readonly BranchOption[];
    branchItems: readonly BranchOption[];
    showBranchSelector: boolean;
    onProjectChange: (projectId: string) => void;
    onDirectoryChange: (directory: string) => void;
    onCreateCustomWorktree?: () => void;
    theme: Theme;
}

const MOBILE_PICKER_ROW = 'h-auto min-h-10 w-full cursor-pointer justify-start px-2 py-2.5 text-start font-normal has-[>svg]:px-2';

function WorktreeCreateActions({ onQuick, onCustom, mobile = false }: {
    onQuick: () => void;
    onCustom?: () => void;
    mobile?: boolean;
}) {
    const { t } = useI18n();
    const size = mobile ? 'lg' : 'sm';
    const className = mobile ? MOBILE_PICKER_ROW : 'h-auto w-full cursor-pointer justify-start gap-2 px-2 py-1.5 text-start font-normal';
    return (
        <>
            <Button variant="ghost" size={size} type="button" className={className} onPointerDown={(e) => { e.stopPropagation(); }} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onQuick(); }}>
                <Icon name="flashlight" className="size-4 shrink-0 text-muted-foreground" />
                {t('chat.chatInput.worktreeQuick')}
            </Button>
            {onCustom ? (
                <Button variant="ghost" size={size} type="button" className={className} onPointerDown={(e) => { e.stopPropagation(); }} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onCustom(); }}>
                    <Icon name="git-branch" className="size-4 shrink-0 text-muted-foreground" />
                    {t('chat.chatInput.worktreeCustom')}
                </Button>
            ) : null}
        </>
    );
}

const getProjectIconColor = (projectColor?: string | null): string | undefined =>
    projectColor ? PROJECT_COLOR_MAP[projectColor] ?? undefined : undefined;

export function ProjectLabel({ project, theme }: { project: DraftTargetProject; theme: Theme }) {
    const projectIconName = project.icon ? PROJECT_ICON_MAP[project.icon] : null;
    const iconColor = getProjectIconColor(project.color);
    const fallbackIcon = project.kind === 'chat' ? (
        <Icon name="chat-4" className="size-3.5 shrink-0 text-muted-foreground/80" />
    ) : projectIconName ? (
        <Icon name={projectIconName} className="size-3.5 shrink-0" style={iconColor ? { color: iconColor } : undefined} />
    ) : (
        <Icon name="folder" className="size-3.5 shrink-0 text-muted-foreground/80" style={iconColor ? { color: iconColor } : undefined} />
    );

    return (
        <span className="inline-flex min-w-0 items-center gap-1.5">
            {project.iconImage ? (
                <span
                    className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center overflow-hidden rounded-[3px]"
                    style={project.iconBackground ? { backgroundColor: project.iconBackground } : undefined}
                >
                    <ProjectIconImage
                        project={{ id: project.id, iconImage: project.iconImage ?? null }}
                        options={{
                            themeVariant: theme.metadata.variant,
                            iconColor: theme.colors.surface.foreground,
                        }}
                        className="h-full w-full object-contain"
                        fallback={fallbackIcon}
                    />
                </span>
            ) : fallbackIcon}
            <span className="truncate">{getProjectDisplayLabel(project)}</span>
        </span>
    );
}

const filterBranches = (props: DraftTargetProps, query: string) => {
    const { projectRootBranchOption, worktreeBranchOptions, selectedDirectory, selectedBranchLabel, selectedBranchIsKnown } = props;
    const items = projectRootBranchOption ? [projectRootBranchOption, ...worktreeBranchOptions] : [...worktreeBranchOptions];
    if (selectedDirectory && !selectedBranchIsKnown && !findIntegrateCheckout(selectedDirectory)
        && !items.some((item) => item.value === selectedDirectory)) {
        items.push({ value: selectedDirectory, label: selectedBranchLabel || selectedDirectory });
    }
    return rankByQuery(items, query, (item) => [item.label, item.value]);
};

function handleSearchKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (isIMECompositionEvent(event)) {
        event.stopPropagation();
        return;
    }
    handleDropdownNavigationKey(event, (key) => {
        event.currentTarget.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
}

function BranchSearch({ target, selectedValue, onChoose, inputRef }: {
    target: DraftTargetProps;
    selectedValue: string;
    onChoose: (value: string) => void;
    inputRef: React.RefObject<HTMLInputElement | null>;
}) {
    const { t } = useI18n();
    const [query, setQuery] = React.useState('');
    const [active, setActive] = React.useState(selectedValue);
    const rows = React.useMemo(() => filterBranches(target, query), [target, query]);
    const activeRow = rows.find((option) => option.value === active) ?? rows[0];
    return (
        <Command className="min-h-0 flex-1" shouldFilter={false} value={activeRow?.value ?? ''} onValueChange={setActive}>
            <CommandInput
                ref={inputRef}
                aria-label={t('chat.chatInput.draftPicker.searchBranches')}
                placeholder={t('chat.chatInput.draftPicker.searchBranches')}
                value={query}
                onValueChange={(next) => {
                    setQuery(next);
                    setActive(next.trim() ? '' : selectedValue);
                }}
                onKeyDown={handleSearchKey}
            />
            <CommandList label={t('chat.chatInput.branch')}>
                {!rows.length && <div role="status" className="px-3 py-6 text-center typography-ui-label text-muted-foreground">
                    {t('session.newWorktree.noBranchesFound')}
                </div>}
                {rows.map((option, index) => {
                    const root = option.value === target.projectRootBranchOption?.value;
                    const previousRoot = rows[index - 1]?.value === target.projectRootBranchOption?.value;
                    return (
                        <React.Fragment key={option.value}>
                            {!query.trim() && (index === 0 || previousRoot) ? (
                                <div className="px-2 py-1.5 typography-meta text-muted-foreground">
                                    {t(root ? 'chat.chatInput.projectRoot' : 'chat.chatInput.worktrees')}
                                </div>
                            ) : null}
                            <CommandItem
                                value={option.value}
                                onSelect={() => onChoose(option.value)}
                                aria-current={selectedValue === option.value || undefined}
                                title={option.value}
                            >
                                <Icon name={root ? 'folder' : 'git-branch'} className="size-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate">{option.pending ? '⏳ ' : ''}{option.label}</span>
                                {selectedValue === option.value ? <Icon name="check" className="size-4 shrink-0" /> : null}
                            </CommandItem>
                        </React.Fragment>
                    );
                })}
            </CommandList>
        </Command>
    );
}

function DraftTargetSelectorsView(props: DraftTargetProps) {
    const { t } = useI18n();
    const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
    const {
        projects,
        selectedProject,
        selectedDirectory,
        selectedBranchLabel,
        hasUncommittedChanges,
        branchItems,
        showBranchSelector,
        onProjectChange,
        onDirectoryChange,
        onCreateCustomWorktree,
        theme,
    } = props;
    const [openPicker, setOpenPicker] = React.useState<'project' | 'worktree' | null>(null);
    const [projectQuery, setProjectQuery] = React.useState('');
    const [projectActiveId, setProjectActiveId] = React.useState<string | null>(null);
    const [projectFocusReturn, setProjectFocusReturn] = React.useState(false);
    const projectTriggerRef = React.useRef<HTMLButtonElement>(null);
    const worktreeTriggerRef = React.useRef<HTMLButtonElement>(null);
    const branchSearchRef = React.useRef<HTMLInputElement>(null);
    const getComposerInput = () => projectTriggerRef.current?.closest('form')?.querySelector<HTMLElement>('[data-chat-input="true"] .cm-content');
    const projectSearchRef = React.useRef<HTMLInputElement>(null);
    const [projectPortalContainer, setProjectPortalContainer] = React.useState<HTMLElement | null>(null);
    const [projectCollisionBoundary, setProjectCollisionBoundary] = React.useState<Element | null>(null);
    const syncProjectPopupContainers = React.useCallback((target: EventTarget | null) => {
        const element = target instanceof HTMLElement ? target : null;
        const dialog = element?.closest('[data-slot="dialog-content"], [role="dialog"]');
        setProjectPortalContainer(dialog instanceof HTMLElement ? dialog : null);
        setProjectCollisionBoundary(element?.closest('main') ?? null);
    }, []);
    React.useEffect(() => {
        if (openPicker) return shortcutRegistry.suspend();
    }, [openPicker]);

    useKeybind('open_draft_project_picker', () => {
        projectTriggerRef.current?.focus();
        setProjectFocusReturn(false);
        setProjectQuery('');
        setProjectActiveId(
            projects.some((project) => project.id === selectedProject.id) ? selectedProject.id : null,
        );
        setOpenPicker('project');
    });
    useKeybind('open_draft_worktree_picker', () => {
        if (!showBranchSelector) return false;
        worktreeTriggerRef.current?.focus();
        setOpenPicker('worktree');
    });

    const filteredProjects = React.useMemo(
        () => openPicker === 'project'
            ? rankByQuery(projects, projectQuery, (project) => [getProjectDisplayLabel(project), project.path])
            : projects,
        [openPicker, projects, projectQuery],
    );

    React.useEffect(() => {
        if (openPicker !== 'project') {
            setProjectQuery('');
            setProjectActiveId(null);
        }
    }, [openPicker]);
    React.useEffect(() => {
        if (openPicker !== 'project') return;
        setProjectActiveId((current) => {
            if (current && filteredProjects.some((project) => project.id === current)) return current;
            return filteredProjects[0]?.id ?? null;
        });
    }, [filteredProjects, openPicker]);

    const addProjectShortcut = formatShortcutForDisplay(getEffectiveShortcutCombo('add_project', shortcutOverrides), '');

    const handleProjectChange = (projectId: string) => {
        onProjectChange(projectId);
        setProjectFocusReturn(true);
        setOpenPicker(null);
    };

    const handleProjectSelect = (projectId: string) => {
        if (!filteredProjects.some((project) => project.id === projectId)) return;
        handleProjectChange(projectId);
    };

    const handleDirectoryChange = (directory: string) => {
        onDirectoryChange(directory);
        setOpenPicker(null);
    };

    return (
        <div className="mb-1.5 flex min-w-0 items-center gap-1.5 px-0.5">
            <Popover.Root
                open={openPicker === 'project'}
                onOpenChange={(open, eventDetails) => {
                    if (open) {
                        setProjectFocusReturn(false);
                        setProjectQuery('');
                        setProjectActiveId(
                            projects.some((project) => project.id === selectedProject.id)
                                ? selectedProject.id
                                : null,
                        );
                        setOpenPicker('project');
                        return;
                    }
                    setProjectQuery('');
                    setProjectActiveId(null);
                    const reason = eventDetails?.reason;
                    setProjectFocusReturn(reason === 'escape-key');
                    setOpenPicker(null);
                }}
                onOpenChangeComplete={(open) => {
                    if (!open && projectFocusReturn) {
                        (getComposerInput() ?? projectTriggerRef.current)?.focus();
                        setProjectFocusReturn(false);
                    }
                    if (open && openPicker === 'project') projectSearchRef.current?.focus();
                }}
            >
                <Popover.Trigger
                    render={
                        <Button
                            ref={projectTriggerRef}
                            variant="ghost"
                            size="sm"
                            aria-haspopup="dialog"
                            className="h-7 min-w-0 w-fit max-w-[42vw] justify-start gap-1 px-1.5 normal-case hover:bg-transparent data-[popup-open]:bg-transparent sm:max-w-[18rem]"
                            onPointerDownCapture={(event) => syncProjectPopupContainers(event.currentTarget)}
                            onFocusCapture={(event) => syncProjectPopupContainers(event.currentTarget)}
                        />
                    }
                >
                    <span className="flex min-w-0 items-center gap-1.5">
                        {selectedProject.kind === 'chat'
                            ? <span className="truncate typography-ui-label">{t('chat.chatInput.chooseProject')}</span>
                            : <ProjectLabel project={selectedProject} theme={theme} />}
                        <Icon name="arrow-down-s" className="size-4 shrink-0 opacity-50" />
                    </span>
                </Popover.Trigger>
                <Popover.Portal container={projectPortalContainer ?? undefined}>
                    <Popover.Positioner
                        side="bottom"
                        align="start"
                        sideOffset={4}
                        collisionAvoidance={{ side: 'none' }}
                        collisionBoundary={projectCollisionBoundary ?? undefined}
                        className="app-region-no-drag z-50"
                    >
                        <Popover.Popup
                            role="dialog"
                            aria-label={t('chat.chatInput.draftPicker.projectTitle')}
                            className={cn(dropdownMenuPopupClass, 'flex w-72 max-w-[calc(100vw-2rem)] flex-col p-0')}
                            initialFocus={false}
                            finalFocus={false}
                        >
                            <Command
                                className="min-h-0 flex-1"
                                shouldFilter={false}
                                value={projectActiveId ?? undefined}
                                onValueChange={setProjectActiveId}
                            >
                                <CommandInput
                                    ref={projectSearchRef}
                                    aria-label={t('chat.chatInput.draftPicker.searchProjects')}
                                    placeholder={t('chat.chatInput.draftPicker.searchProjects')}
                                    value={projectQuery}
                                    onValueChange={setProjectQuery}
                                    onKeyDown={handleSearchKey}
                                />
                                <CommandList label={t('chat.chatInput.draftPicker.projectTitle')}>
                                    {filteredProjects.length === 0 ? (
                                        <div role="status" className="px-3 py-6 text-center typography-ui-label text-muted-foreground">
                                            {t('chat.chatInput.draftPicker.noProjectsFound')}
                                        </div>
                                    ) : (
                                        filteredProjects.map((project) => (
                                            <CommandItem
                                                key={project.id}
                                                value={project.id}
                                                onSelect={handleProjectSelect}
                                                aria-current={project.id === selectedProject.id ? true : undefined}
                                                className="max-w-full"
                                            >
                                                <span className="min-w-0 flex-1 truncate">
                                                    <ProjectLabel project={project} theme={theme} />
                                                </span>
                                                {project.id === selectedProject.id ? (
                                                    <Icon name="check" className="size-4 shrink-0 text-muted-foreground" />
                                                ) : null}
                                            </CommandItem>
                                        ))
                                    )}
                                    <CommandItem
                                        value={ADD_PROJECT_ITEM}
                                        onSelect={() => {
                                            setOpenPicker(null);
                                            sessionEvents.requestDirectoryDialog();
                                        }}
                                        className="max-w-full"
                                    >
                                        <Icon name="folder-add" className="size-4 shrink-0 text-muted-foreground" />
                                        <span className="min-w-0 flex-1 truncate">{t('chat.chatInput.draftPicker.addProject')}</span>
                                        {addProjectShortcut ? <span className="shrink-0 ps-3 typography-meta text-muted-foreground">{addProjectShortcut}</span> : null}
                                    </CommandItem>
                                </CommandList>
                            </Command>
                            <GlassRedrawGuard />
                        </Popover.Popup>
                    </Popover.Positioner>
                </Popover.Portal>
            </Popover.Root>

            {showBranchSelector ? (
                <Popover.Root
                    open={openPicker === 'worktree'}
                    onOpenChange={(open, details) => {
                        if (open) setOpenPicker('worktree');
                        else {
                            setOpenPicker(null);
                            if (details.reason === 'escape-key') (getComposerInput() ?? worktreeTriggerRef.current)?.focus();
                        }
                    }}
                >
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Popover.Trigger
                                render={<Button ref={worktreeTriggerRef} variant="ghost" size="sm" type="button" />}
                                onPointerDownCapture={(event) => syncProjectPopupContainers(event.currentTarget)}
                                onFocusCapture={(event) => syncProjectPopupContainers(event.currentTarget)}
                                className="h-7 min-w-0 w-fit max-w-[48vw] sm:max-w-[20rem] bg-transparent px-1.5 normal-case"
                            >
                                {hasUncommittedChanges ? (
                                    <Icon name="alert" className="size-3.5 shrink-0 text-[var(--status-warning)]" aria-label={t('chat.draftDirtyNotice.indicatorAria')} />
                                ) : null}
                                <span className="truncate">{selectedBranchLabel ?? t('chat.chatInput.branch')}</span>
                                <Icon name="arrow-down-s" className="size-4 shrink-0 opacity-50" />
                            </Popover.Trigger>
                        </TooltipTrigger>
                        {hasUncommittedChanges ? (
                            <TooltipContent showArrow side="top" sideOffset={8} className="max-w-72">
                                <span className="block whitespace-pre-line">{t('chat.draftDirtyNotice.tooltip')}</span>
                            </TooltipContent>
                        ) : null}
                    </Tooltip>
                    <Popover.Portal container={projectPortalContainer ?? undefined}>
                        <Popover.Positioner side="bottom" align="start" sideOffset={4} collisionBoundary={projectCollisionBoundary ?? undefined} className="app-region-no-drag z-50">
                            <Popover.Popup
                                role="dialog"
                                aria-label={t('chat.chatInput.branch')}
                                className={cn(dropdownMenuPopupClass, 'flex w-80 max-w-[calc(100vw-2rem)] flex-col p-0')}
                                initialFocus={branchSearchRef}
                                finalFocus={false}
                            >
                                {openPicker === 'worktree' && (
                                    <BranchSearch
                                        target={props}
                                        inputRef={branchSearchRef}
                                        selectedValue={selectedDirectory ?? branchItems[0]?.value ?? normalizePath(selectedProject.path) ?? ''}
                                        onChoose={(value) => {
                                            handleDirectoryChange(value);
                                            (getComposerInput() ?? worktreeTriggerRef.current)?.focus();
                                        }}
                                    />
                                )}
                                <div className="shrink-0 border-t p-1">
                                    <WorktreeCreateActions
                                        onQuick={() => { setOpenPicker(null); void createWorktreeDraft(); }}
                                        onCustom={onCreateCustomWorktree ? () => { setOpenPicker(null); onCreateCustomWorktree(); } : undefined}
                                    />
                                </div>
                                <GlassRedrawGuard />
                            </Popover.Popup>
                        </Popover.Positioner>
                    </Popover.Portal>
                </Popover.Root>
            ) : null}
            <DraftFolderTarget />
            <div className="ms-auto flex shrink-0 items-center gap-2">
                <DraftsHerePicker />
            </div>
        </div>
    );
}

interface ProjectPickerSheetProps {
    open: boolean;
    onClose: () => void;
    projects: readonly DraftTargetProject[];
    selectedProjectId: string;
    onSelectProject: (projectId: string) => void;
    theme: Theme;
    title: string;
    searchPlaceholder: string;
    addProjectLabel?: string;
}

export function ProjectPickerSheet({
    open,
    onClose,
    projects,
    selectedProjectId,
    onSelectProject,
    theme,
    title,
    searchPlaceholder,
    addProjectLabel,
}: ProjectPickerSheetProps) {
    const [query, setQuery] = React.useState('');

    React.useEffect(() => {
        setQuery('');
    }, [open]);

    return (
        <MobileOverlayPanel open={open} title={title} onClose={onClose}>
            <div className="flex flex-col gap-2 px-3 pb-4 pt-1">
                <Input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    aria-label={searchPlaceholder}
                    placeholder={searchPlaceholder}
                    className="h-9"
                />
                <div className="flex flex-col">
                    {rankByQuery(projects, query, (project) => [getProjectDisplayLabel(project), project.path])
                        .map((project) => (
                            <Button
                                variant="ghost"
                                size="lg"
                                key={project.id}
                                type="button"
                                className={MOBILE_PICKER_ROW}
                                onClick={() => {
                                    onSelectProject(project.id);
                                    onClose();
                                }}
                            >
                                <span className="min-w-0 flex-1"><ProjectLabel project={project} theme={theme} /></span>
                                {project.id === selectedProjectId ? (
                                    <Icon name="check" className="size-4 flex-shrink-0 text-muted-foreground" />
                                ) : null}
                            </Button>
                        ))}
                    {addProjectLabel && (
                        <Button
                            variant="ghost"
                            size="lg"
                            type="button"
                            className={MOBILE_PICKER_ROW}
                            onClick={() => {
                                onClose();
                                sessionEvents.requestDirectoryDialog();
                            }}
                        >
                            <Icon name="add" className="size-4 shrink-0 text-muted-foreground" />
                            {addProjectLabel}
                        </Button>
                    )}
                </div>
            </div>
        </MobileOverlayPanel>
    );
}

export function MobileDraftTargetSheets(
    props: DraftTargetProps & {
        openPicker: 'project' | 'branch' | null;
        onOpenPickerChange: (picker: 'project' | 'branch' | null) => void;
    },
) {
    const { t } = useI18n();
    const {
        projects,
        selectedProject,
        selectedDirectory,
        projectRootBranchOption,
        branchItems,
        onProjectChange,
        onDirectoryChange,
        onCreateCustomWorktree,
        openPicker,
        onOpenPickerChange,
        theme,
    } = props;

    useKeybind('open_draft_project_picker', () => onOpenPickerChange('project'));
    useKeybind('open_draft_worktree_picker', () => {
        if (!props.showBranchSelector) return false;
        onOpenPickerChange('branch');
    });
    const [branchQuery, setBranchQuery] = React.useState('');

    const branches = openPicker === 'branch' ? filterBranches(props, branchQuery) : [];
    React.useEffect(() => {
        setBranchQuery('');
    }, [openPicker]);

    return (
        <>
            <ProjectPickerSheet
                open={openPicker === 'project'}
                onClose={() => onOpenPickerChange(null)}
                projects={projects}
                selectedProjectId={selectedProject.id}
                onSelectProject={onProjectChange}
                theme={theme}
                title={t('chat.chatInput.draftPicker.projectTitle')}
                searchPlaceholder={t('chat.chatInput.draftPicker.searchProjects')}
                addProjectLabel={t('chat.chatInput.draftPicker.addProject')}
            />
            <MobileOverlayPanel
                open={openPicker === 'branch'}
                title={t('chat.chatInput.branch')}
                onClose={() => onOpenPickerChange(null)}
            >
                <div className="flex flex-col gap-2 px-3 pb-4 pt-1">
                    <Input
                        value={branchQuery}
                        onChange={(event) => setBranchQuery(event.target.value)}
                        aria-label={t('chat.chatInput.draftPicker.searchBranches')}
                        placeholder={t('chat.chatInput.draftPicker.searchBranches')}
                        className="h-9"
                    />
                    <div className="flex flex-col">
                        {(() => {
                            const selectedValue = selectedDirectory
                                ?? branchItems[0]?.value
                                ?? normalizePath(selectedProject.path)
                                ?? '';
                            const renderRow = (value: string, label: React.ReactNode, key?: string) => (
                                <Button
                                    variant="ghost"
                                    size="lg"
                                    key={key ?? value}
                                    type="button"
                                    className={MOBILE_PICKER_ROW}
                                    onClick={() => {
                                        onDirectoryChange(value);
                                        onOpenPickerChange(null);
                                    }}
                                >
                                    <span className="min-w-0 flex-1 truncate">{label}</span>
                                    {value === selectedValue ? (
                                        <Icon name="check" className="size-4 flex-shrink-0 text-muted-foreground" />
                                    ) : null}
                                </Button>
                            );
                            return (
                                <>
                                    {projectRootBranchOption && branches.includes(projectRootBranchOption) ? (
                                        <>
                                            <div className="px-2 pb-1 pt-1.5 text-muted-foreground typography-meta">
                                                {t('chat.chatInput.projectRoot')}
                                            </div>
                                            {renderRow(projectRootBranchOption.value, projectRootBranchOption.label)}
                                        </>
                                    ) : null}
                                    <div className="my-1 h-px bg-border" />
                                    <WorktreeCreateActions
                                        mobile
                                        onQuick={() => { onOpenPickerChange(null); void createWorktreeDraft(); }}
                                        onCustom={onCreateCustomWorktree ? () => { onOpenPickerChange(null); onCreateCustomWorktree(); } : undefined}
                                    />
                                    <div className="my-1 h-px bg-border" />
                                    <div className="px-2 pb-1 pt-2 text-muted-foreground typography-meta">
                                        {t('chat.chatInput.worktrees')}
                                    </div>
                                    {branches.filter((option) => option !== projectRootBranchOption)
                                        .map((option) => renderRow(option.value, `${option.pending ? '⏳ ' : ''}${option.label}`))}
                                    {!branches.length && <div role="status" className="px-2 py-2 typography-meta text-muted-foreground">
                                        {t('session.newWorktree.noBranchesFound')}
                                    </div>}
                                </>
                            );
                        })()}
                    </div>
                </div>
            </MobileOverlayPanel>
        </>
    );
}

export const DraftTargetSelectors = React.memo(DraftTargetSelectorsView);
