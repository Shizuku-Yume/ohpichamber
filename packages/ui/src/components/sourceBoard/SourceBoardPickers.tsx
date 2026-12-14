import * as React from 'react';
import { Popover } from '@base-ui/react/popover';

import { ProjectLabel, ProjectPickerSheet } from '@/components/chat/composer/ui/DraftTargetSelectors';
import { useProjectsInSidebarOrder } from '@/components/session/sidebar/list/useProjectsInSidebarOrder';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { dropdownMenuPopupClass } from '@/components/ui/dropdown-menu.styles';
import { handleDropdownNavigationKey } from '@/components/ui/dropdown-navigation';
import { dropdownTriggerVariants } from '@/components/ui/dropdown-trigger';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { MobileSheetRow, MobileSheetSearch } from '@/components/ui/MobileSheetList';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import type { ProjectEntry } from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import { rankByQuery } from '@/lib/search/fuzzySearch';
import { cn, formatDirectoryName } from '@/lib/utils';

import { repositoryLabel } from './boardRepository';

const projectName = (project: ProjectEntry): string => project.label?.trim() || formatDirectoryName(project.path) || project.path;

function useScopePicker() {
    const [open, setOpen] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const changeOpen = (next: boolean) => {
        setOpen(next);
        setQuery('');
    };
    return { open, changeOpen, query, setQuery };
}

function ScopePickerPopup<T extends { id: string }>({
    picker, trigger, ariaLabel, searchLabel, emptyText, items, selectedId, renderLabel, onSelect,
}: {
    picker: ReturnType<typeof useScopePicker>;
    trigger: React.ReactElement;
    ariaLabel: string;
    searchLabel: string;
    emptyText: string;
    items: readonly T[];
    selectedId: string;
    renderLabel: (item: T) => React.ReactNode;
    onSelect: (item: T) => void;
}) {
    const searchRef = React.useRef<HTMLInputElement>(null);
    const [activeId, setActiveId] = React.useState<string | null>(null);
    const active = activeId && items.some((item) => item.id === activeId) ? activeId : items[0]?.id ?? '';

    return (
        <Popover.Root
            open={picker.open}
            onOpenChange={(next) => {
                setActiveId(next ? selectedId : null);
                picker.changeOpen(next);
            }}
        >
            <Popover.Trigger render={trigger} />
            <Popover.Portal>
                <Popover.Positioner side="bottom" align="start" sideOffset={4} className="z-50">
                    <Popover.Popup
                        role="dialog"
                        aria-label={ariaLabel}
                        className={cn(dropdownMenuPopupClass, 'flex w-72 max-w-[calc(100vw-2rem)] flex-col p-0')}
                        initialFocus={searchRef}
                    >
                        <Command
                            className="min-h-0 flex-1"
                            shouldFilter={false}
                            vimBindings={false}
                            value={active}
                            onValueChange={setActiveId}
                        >
                            <CommandInput
                                ref={searchRef}
                                aria-label={searchLabel}
                                placeholder={searchLabel}
                                value={picker.query}
                                onValueChange={picker.setQuery}
                                onKeyDown={(event) => {
                                    if (handleDropdownNavigationKey(event, (key) => {
                                        event.currentTarget.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
                                    })) return;
                                    if (isIMECompositionEvent(event)) event.stopPropagation();
                                }}
                            />
                            <CommandList label={ariaLabel}>
                                {items.length === 0 ? (
                                    <div role="status" className="px-3 py-6 text-center typography-ui-label text-muted-foreground">{emptyText}</div>
                                ) : items.map((item) => {
                                    const selected = item.id === selectedId;
                                    return (
                                        <CommandItem
                                            key={item.id}
                                            value={item.id}
                                            aria-current={selected || undefined}
                                            className="max-w-full"
                                            onSelect={() => {
                                                onSelect(item);
                                                picker.changeOpen(false);
                                            }}
                                        >
                                            <span className="min-w-0 flex-1 truncate">{renderLabel(item)}</span>
                                            {selected ? <Icon name="check" className="size-4 shrink-0 text-muted-foreground" /> : null}
                                        </CommandItem>
                                    );
                                })}
                            </CommandList>
                        </Command>
                    </Popover.Popup>
                </Popover.Positioner>
            </Popover.Portal>
        </Popover.Root>
    );
}

export const SourceBoardProjectPicker: React.FC<{
    projects: readonly ProjectEntry[];
    selected: ProjectEntry;
    onSelect: (projectId: string) => void;
    ariaLabel: string;
    size: 'toolbar' | 'inline';
    sheet?: boolean;
}> = ({ projects, selected, onSelect, ariaLabel, size, sheet = false }) => {
    const { t } = useI18n();
    const { currentTheme } = useThemeSystem();
    const picker = useScopePicker();
    const { open, query, changeOpen } = picker;
    const orderedProjects = useProjectsInSidebarOrder(projects, open);
    const ranked = React.useMemo(
        () => query ? rankByQuery(orderedProjects, query, (project) => [projectName(project), project.path]) : orderedProjects,
        [orderedProjects, query],
    );
    const searchLabel = t('chat.chatInput.draftPicker.searchProjects');
    const trigger = (
        <Button
            variant="outline"
            aria-label={ariaLabel}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={sheet ? () => changeOpen(true) : undefined}
            className={cn(dropdownTriggerVariants(), 'min-w-0 w-fit', size === 'toolbar' ? 'max-w-[16rem]' : 'max-w-[14rem]')}
        >
            <ProjectLabel project={selected} theme={currentTheme} />
            <Icon name="arrow-down-s" className="size-4 opacity-50" />
        </Button>
    );

    if (sheet) {
        return (
            <>
                {trigger}
                <ProjectPickerSheet
                    open={open}
                    onClose={() => changeOpen(false)}
                    projects={orderedProjects}
                    selectedProjectId={selected.id}
                    onSelectProject={onSelect}
                    theme={currentTheme}
                    title={ariaLabel}
                    searchPlaceholder={searchLabel}
                />
            </>
        );
    }

    return (
        <ScopePickerPopup
            picker={picker}
            trigger={trigger}
            ariaLabel={ariaLabel}
            searchLabel={searchLabel}
            emptyText={t('chat.chatInput.draftPicker.noProjectsFound')}
            items={ranked}
            selectedId={selected.id}
            renderLabel={(project) => <ProjectLabel project={project} theme={currentTheme} />}
            onSelect={(project) => onSelect(project.id)}
        />
    );
};

type RepositoryEntry = { id: string; repository: string | null; label: string };

export const SourceBoardRepositoryPicker: React.FC<{
    repositories: readonly string[];
    selected: string | null;
    root: string;
    allAvailable: boolean;
    onSelect: (repository: string | null) => void;
    sheet?: boolean;
}> = ({ repositories, selected, root, allAvailable, onSelect, sheet = false }) => {
    const { t } = useI18n();
    const picker = useScopePicker();
    const { open, query, changeOpen, setQuery } = picker;
    const ariaLabel = t('sourceBoard.repository.label');
    const searchLabel = t('sourceBoard.repository.search');
    const allLabel = t('sourceBoard.repository.all');
    const emptyText = t('sourceBoard.repository.noneFound');
    const entries = React.useMemo<RepositoryEntry[]>(() => {
        const found = query
            ? rankByQuery(repositories, query, (repository) => [repositoryLabel(repository, root)])
            : repositories;
        const repositoryEntries = found.map((repository) => ({ id: `repository:${repository}`, repository, label: repositoryLabel(repository, root) }));
        return allAvailable && !query ? [{ id: 'all', repository: null, label: allLabel }, ...repositoryEntries] : repositoryEntries;
    }, [allAvailable, allLabel, query, repositories, root]);
    const selectedId = selected === null ? 'all' : `repository:${selected}`;
    const trigger = (
        <Button
            variant="outline"
            aria-label={ariaLabel}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={sheet ? () => changeOpen(true) : undefined}
            className={cn(dropdownTriggerVariants(), 'min-w-0 w-fit max-w-[16rem] shrink')}
        >
            <Icon name="folder-3" className="size-3.5" />
            <span className="truncate">{selected === null ? allLabel : repositoryLabel(selected, root)}</span>
            <Icon name="arrow-down-s" className="size-4 opacity-50" />
        </Button>
    );

    if (sheet) {
        return (
            <>
                {trigger}
                <MobileOverlayPanel
                    open={open}
                    title={ariaLabel}
                    onClose={() => changeOpen(false)}
                    subheader={<MobileSheetSearch value={query} onChange={setQuery} placeholder={searchLabel} />}
                >
                    {entries.length === 0 ? (
                        <div role="status" className="px-3 py-6 text-center typography-meta text-muted-foreground">{emptyText}</div>
                    ) : entries.map((entry) => (
                        <MobileSheetRow key={entry.id} selected={entry.id === selectedId} onClick={() => {
                            onSelect(entry.repository);
                            changeOpen(false);
                        }}>
                            {entry.label}
                        </MobileSheetRow>
                    ))}
                </MobileOverlayPanel>
            </>
        );
    }

    return (
        <ScopePickerPopup
            picker={picker}
            trigger={trigger}
            ariaLabel={ariaLabel}
            searchLabel={searchLabel}
            emptyText={emptyText}
            items={entries}
            selectedId={selectedId}
            renderLabel={(entry) => entry.label}
            onSelect={(entry) => onSelect(entry.repository)}
        />
    );
};
