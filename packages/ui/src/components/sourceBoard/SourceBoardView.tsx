import * as React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { dropdownTriggerVariants } from '@/components/ui/dropdown-trigger';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { SortableTabsStrip } from '@/components/ui/sortable-tabs-strip';
import { NewWorktreeDialog } from '@/components/session/NewWorktreeDialog';
import { ReferenceBrowserList, ReferenceBrowserSearch } from '@/components/references/ReferenceBrowser';
import { IDLE_PULL_STATUS, readyValue, useReferenceBrowser } from '@/components/references/useReferenceBrowser';
import { ReferencePreview } from '@/components/references/ReferencePreview';
import type { ReferenceCommentActions } from '@/components/references/ReferenceComments';
import {
    canChangeReferenceState,
    DEFAULT_REPOSITORY_FILTER,
    REPOSITORY_KIND_ICONS,
    referenceNumberLabel,
    referencePickerItemKey,
    repositoryKindOfTab,
    repositoryKindTabs,
    type ReferencePickerItem,
    type ReferencePickerSelection,
} from '@/components/references/referencePickerItems';
import { itemDirectory } from '@/components/references/acrossRepositories';
import { usePreviewReturnScroll } from '@/components/references/usePreviewReturnScroll';
import { forgetRepositoryPullStatus, forgetRepositoryPullStatuses, useRepositoryAcrossReferenceList, useRepositoryHostProvider, useRepositoryReadContext, useRepositoryReferenceList } from '@/components/references/referenceSources';
import { openExternalUrl } from '@/lib/url';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import type {
    ProjectEntry,
    PullRequestStackLayer,
    RepositoryReference,
    RepositoryReferenceKind,
    SourceControlReadContext,
} from '@/lib/api/types';
import { useI18n } from '@/lib/i18n';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import { useRepositoryUrlMatcher } from '@/lib/source-control/repositoryUrlMatcher';
import { MOBILE_HEADER_BUTTON_CLASS, MOBILE_HEADER_CLASS } from '@/components/ui/mobileHeader';
import { cn } from '@/lib/utils';
import { useTrackedItems } from '@/lib/trackedItems/interest';
import { type TrackedItem } from '@/lib/trackedItems/model';
import { normalizeProjectPath, resolveProjectForSessionDirectory } from '@/lib/projectResolution';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSourceBoardChoice, useSourceBoardStore } from '@/stores/useSourceBoardStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';

import { SourceBoardActions, SourceBoardPullLinks, SourceBoardStateMenuItems, type SourceBoardProject } from './SourceBoardActions';
import { SourceBoardReply } from './SourceBoardReply';
import { SourceBoardAcrossNote } from './SourceBoardAcrossNote';
import { SourceBoardChecksDialog } from './SourceBoardChecksDialog';
import { SourceBoardAssignees, SourceBoardLabels, SourceBoardReviewerPicker } from './SourceBoardMetaEditors';
import { SourceBoardProjectPicker, SourceBoardRepositoryPicker } from './SourceBoardPickers';
import { choiceForFocus, shouldRememberAll, useBoardRepository, useLinkRepository } from './boardRepository';
import { isSameRepositoryItemLink } from './openTrackerItem';
import { usePullAttachments } from './pullAttachments';
import { useThreadActions } from './threadActions';
import { updateRepositoryItemText } from './updateItemText';
import { deleteRepositoryComment, updateRepositoryComment } from './updateItemComment';
import { useBoardRevalidation } from './useBoardRevalidation';

const NO_REPOSITORIES: readonly string[] = [];
const NO_FOLLOWED: TrackedItem[] = [];
const LIST_MIN_WIDTH = 280;
const NARROW_BOARD_WIDTH = 960;
const LIST_MAX_FRACTION = 0.6;

const openIntegrationsSettings = () => {
    const ui = useUIStore.getState();
    ui.setSettingsPage('integrations');
    ui.setSettingsDialogOpen(true);
};


export const SourceBoardView: React.FC = () => {
    const open = useUIStore((state) => state.isSourceBoardOpen);
    const [opened, setOpened] = React.useState(open);
    if (open && !opened) setOpened(true);
    const boardRef = React.useRef<HTMLDivElement>(null);
    const wasOpenRef = React.useRef(open);
    React.useEffect(() => {
        if (open && !wasOpenRef.current) boardRef.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true });
        wasOpenRef.current = open;
    }, [open]);
    if (!opened) return null;
    return (
        <div
            ref={boardRef}
            className={cn('absolute inset-0 z-10 flex flex-col bg-background', !open && 'invisible')}
            inert={!open || undefined}
        >
            <ErrorBoundary><SourceBoard layout="desktop" /></ErrorBoundary>
        </div>
    );
};

export const MobileSourceBoard: React.FC<{ onLeave: () => void; onClose: () => void }> = ({ onLeave, onClose }) => (
    <div className="flex h-full min-h-0 flex-col">
        <SourceBoard layout="mobile" onLeave={onLeave} onClose={onClose} />
    </div>
);

const MobileBoardHeader: React.FC<{ onClose?: () => void; onBack?: () => void; children?: React.ReactNode }> = ({ onClose, onBack, children }) => {
    const { t } = useI18n();
    const action = onBack ?? onClose;
    return (
        <header className={cn(MOBILE_HEADER_CLASS, 'border-b border-edge')}>
            {action ? (
                <Button variant="ghost" size="icon"
                    type="button"
                    className={MOBILE_HEADER_BUTTON_CLASS}
                    aria-label={onBack ? t('references.picker.actions.back') : t('mobile.surface.closeAria')}
                    onClick={action}
                    style={{ touchAction: 'manipulation' }}
                >
                    <Icon name={onBack ? 'arrow-left' : 'close'} className="size-5" />
                </Button>
            ) : null}
            <div className="flex min-w-0 flex-1 items-center">{children}</div>
        </header>
    );
};

type SourceBoardLayout = 'desktop' | 'mobile';

const SourceBoard: React.FC<{ layout: SourceBoardLayout; onLeave?: () => void; onClose?: () => void }> = ({ layout, onLeave, onClose }) => {
    const { t } = useI18n();
    const projects = useProjectsStore((state) => state.projects);
    const activeProjectId = useProjectsStore((state) => state.activeProjectId);
    const choice = useSourceBoardChoice();
    const updateChoice = useSourceBoardStore((state) => state.update);
    const desktopBoardOpen = useUIStore((state) => state.isSourceBoardOpen);
    const onScreen = layout === 'mobile' || desktopBoardOpen;
    useBoardRevalidation(onScreen);

    const project = projects.find((entry) => entry.id === choice.projectId)
        ?? projects.find((entry) => entry.id === activeProjectId)
        ?? projects[0]
        ?? null;
    const projectRoot = project ? normalizeProjectPath(project.path) : null;
    const focusPending = useSourceBoardStore((state) => state.repositoryFocus !== null);
    const storedAll = project ? choice.allRepositoriesByProject[project.id] : undefined;
    const repository = useBoardRepository(projectRoot, choiceForFocus({
        path: project ? choice.repositoryByProject[project.id] ?? null : null,
        all: storedAll,
    }, focusPending));
    const projectId = project?.id;
    const rememberAll = shouldRememberAll(repository, storedAll, focusPending);
    React.useEffect(() => {
        if (rememberAll && projectId) updateChoice({ allRepositoriesByProject: { [projectId]: true } });
    }, [projectId, rememberAll, updateChoice]);
    const directory = repository.directory;
    const allRepositories = repository.all ? repository.repositories : null;
    const hostProvider = useRepositoryHostProvider(allRepositories ? null : directory);
    const hasRepository = allRepositories !== null || (hostProvider !== 'none' && hostProvider !== null);

    const projectPicker = project ? (
        <SourceBoardProjectPicker
            projects={projects}
            selected={project}
            onSelect={(projectId) => {
                useSourceBoardStore.getState().clearRepositoryFocus();
                updateChoice({ projectId });
            }}
            ariaLabel={t('sourceBoard.project.label')}
            size="toolbar"
            sheet={layout === 'mobile'}
        />
    ) : null;
    const repositoryPicker = projectRoot && directory && repository.choosable ? (
        <SourceBoardRepositoryPicker
            repositories={repository.repositories}
            selected={allRepositories ? null : directory}
            root={projectRoot}
            allAvailable={repository.allAvailable}
            onSelect={(repositoryPath) => {
                if (!project) return;
                updateChoice(repositoryPath === null
                    ? { allRepositoriesByProject: { [project.id]: true } }
                    : { repositoryByProject: { [project.id]: repositoryPath }, allRepositoriesByProject: { [project.id]: false } });
            }}
            sheet={layout === 'mobile'}
        />
    ) : null;
    const projectScope = <>{projectPicker}{repositoryPicker}</>;


    if (!hasRepository) {
        return (
            <>
                {layout === 'mobile' ? (
                    <MobileBoardHeader onClose={onClose}>{projectScope}</MobileBoardHeader>
                ) : (
                    <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border/60 px-2">{projectScope}</div>
                )}
                {repository.status === 'ready' ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center typography-meta text-muted-foreground">
                        <span>{t(projects.length === 0 ? 'sourceBoard.empty.noProjects' : 'sourceBoard.empty.noSource')}</span>
                        {projects.length > 0 ? (
                            <Button size="sm" variant="outline" onClick={openIntegrationsSettings}>{t('references.picker.actions.openSettings')}</Button>
                        ) : null}
                    </div>
                ) : (
                    <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center typography-meta text-muted-foreground">
                        {repository.status !== 'failed' ? <Icon name="loader-4" className="size-5 animate-spin" /> : null}
                        <span>{t(repository.status === 'failed' ? 'gitView.empty.discoverFailed' : 'gitView.empty.discoveringRepositories')}</span>
                        {repository.status === 'failed' ? (
                            <Button size="sm" variant="outline" onClick={repository.retry}>
                                <Icon name="refresh" className="size-3.5" />
                                {t('gitView.empty.retryDiscovery')}
                            </Button>
                        ) : null}
                    </div>
                )}
            </>
        );
    }

    return (
        <>
            {repository.discoveryFailed && repository.status === 'ready' ? (
                <div role="status" className="flex shrink-0 items-center gap-2 px-3 py-2 typography-meta text-muted-foreground">
                    <span>{t('gitView.empty.discoverFailed')}</span>
                    <Button size="sm" variant="outline" onClick={repository.retry}>{t('gitView.empty.retryDiscovery')}</Button>
                </div>
            ) : null}
            <SourceBoardBody
                key={`${allRepositories ? 'all:' : ''}${directory}`}
                project={project}
                directory={directory}
                repositoryDiscoveryPending={repository.discoveryPending}
                projectRoot={projectRoot}
                allRepositories={allRepositories}
                projects={projects}
                scopePicker={projectScope}
                kinds={{ repository: { provider: allRepositories || hostProvider === 'none' ? null : hostProvider } }}
                layout={layout}
                onScreen={onScreen}
                onLeave={onLeave}
                onClose={onClose}
            />
        </>
    );
};

const SourceBoardBody: React.FC<{
    project: ProjectEntry | null;
    directory: string | null;
    repositoryDiscoveryPending: boolean;
    /** The project's root, which a pinned link's repository is looked up under. */
    projectRoot: string | null;
    /** The repositories listed together, or null while one folder is read. */
    allRepositories: readonly string[] | null;
    projects: ProjectEntry[];
    scopePicker: React.ReactNode;
    kinds: { repository: { provider: string | null } };
    layout: SourceBoardLayout;
    onScreen: boolean;
    onLeave?: () => void;
    onClose?: () => void;
}> = ({ project, directory, repositoryDiscoveryPending, projectRoot, allRepositories, projects, scopePicker, kinds, layout, onScreen, onLeave, onClose }) => {
    const isMobile = layout === 'mobile';
    const { t } = useI18n();
    const { sourceControl } = useRuntimeAPIs();
    // An item another surface asked to show: an issue or PR by its link. It is
    // read on its own, not typed into the search: the list stays as it was,
    // and the preview opens on the item.
    const [pinnedLink, setPinnedLink] = React.useState<{ kind: RepositoryReferenceKind; url: string; focus?: typeof repositoryFocus } | null>(null);
    const [pinRequest, setPinRequest] = React.useState(0);
    // The item is read through the repository its link names, which under an
    // established root may be a submodule the list does not read: opened from
    // there, its labels, comments and Changes links belong to that repository.
    const pinnedLinkFolder = useLinkRepository(projectRoot ?? '', pinnedLink?.url ?? '', {
        enabled: Boolean(projectRoot && pinnedLink),
    });
    const pinnedDirectory = pinnedLink && pinnedLinkFolder.status === 'ready' ? pinnedLinkFolder.directory : directory;
    const pinnedSingle = useRepositoryReferenceList({
        enabled: pinnedLink !== null && allRepositories === null && pinnedLinkFolder.status === 'ready',
        directory: pinnedDirectory,
        kind: pinnedLink?.kind ?? 'issue',
        filter: DEFAULT_REPOSITORY_FILTER,
        query: pinnedLink?.url ?? '',
    });
    const pinnedAcross = useRepositoryAcrossReferenceList({
        enabled: pinnedLink !== null && allRepositories !== null,
        directories: allRepositories ?? NO_REPOSITORIES,
        kind: pinnedLink?.kind ?? 'issue',
        filter: DEFAULT_REPOSITORY_FILTER,
        query: pinnedLink?.url ?? '',
    });
    const pinnedLookup = allRepositories ? pinnedAcross : pinnedSingle;
    const urls = useRepositoryUrlMatcher();
    // Past the project's fork network a link is read with the project's account
    // where that account's host is the link's, and only read.
    const outsideDirectory = allRepositories?.[0] ?? pinnedDirectory;
    const pinnedFolderValue = useRepositoryReadContext(pinnedLink ? outsideDirectory : null);
    const pinnedFolderContext = pinnedFolderValue && pinnedFolderValue !== 'missing' ? pinnedFolderValue : null;
    const pinnedHost = pinnedLink ? urls.match(pinnedLink.url) : null;
    const namesPinnedLink = (item: RepositoryReference) => pinnedLink !== null && isSameRepositoryItemLink(item.url, pinnedLink.url, urls);
    const pinnedAcrossItem = allRepositories ? pinnedAcross.items.find(namesPinnedLink) ?? null : null;
    const pinnedAskedItem = allRepositories ? pinnedAcrossItem : pinnedSingle.items.find(namesPinnedLink) ?? null;
    const asksOutside = pinnedLink !== null && (allRepositories !== null || pinnedLinkFolder.status === 'ready')
        && !pinnedAskedItem
        && (pinnedLookup.status === 'ready' || pinnedLookup.status === 'unavailable' || (pinnedLookup.status === 'error' && !pinnedLinkFolder.owned))
        && pinnedFolderContext !== null && pinnedHost?.provider === pinnedFolderContext.provider && pinnedHost.instance === pinnedFolderContext.instance;
    const pinnedOutside = useRepositoryReferenceList({
        enabled: asksOutside,
        directory: outsideDirectory,
        kind: pinnedLink?.kind ?? 'issue',
        filter: DEFAULT_REPOSITORY_FILTER,
        query: pinnedLink?.url ?? '',
        linked: true,
    });
    const pinnedOutsideItem = asksOutside ? pinnedOutside.items.find(namesPinnedLink) ?? null : null;
    const pinnedReference = pinnedAskedItem ?? pinnedOutsideItem;
    const pinnedFolder = pinnedOutsideItem ? outsideDirectory : allRepositories ? pinnedAcrossItem?.directory : pinnedDirectory;
    const pinnedItem = React.useMemo<ReferencePickerItem | null>(() => (
        pinnedReference ? { source: 'repository', reference: pinnedReference, directory: pinnedFolder ?? undefined } : null
    ), [pinnedFolder, pinnedReference]);
    const browser = useReferenceBrowser({
        source: 'repository',
        directory,
        directories: allRepositories,
        isMobile,
        pinnedItem,
        onScreen, crossReferences: true,
    });
    // The item a link asked to show is followed like a listed one; a lookup
    // that fell back to a search lists others, which are not.
    const pinnedFollowed = React.useMemo(() => (
        pinnedLookup.followed.filter((item) => item.number === pinnedReference?.number)
    ), [pinnedLookup.followed, pinnedReference]);
    useTrackedItems(onScreen && pinnedItem ? pinnedFollowed : NO_FOLLOWED);
    const { previewItem, setQuery, selectRepositoryKind, showItem } = browser;
    const shownPinRequestRef = React.useRef(0);
    const repositoryFocus = useSourceBoardStore((state) => state.repositoryFocus);
    // Taken once per request: a remount after discovery re-pins the same item,
    // while the store keeps it until it has actually been shown.
    const takenRepositoryFocusRef = React.useRef<typeof repositoryFocus>(null);
    React.useEffect(() => {
        if (!repositoryFocus || takenRepositoryFocusRef.current === repositoryFocus) return;
        takenRepositoryFocusRef.current = repositoryFocus;
        setPinRequest((request) => request + 1);
        selectRepositoryKind(repositoryFocus.kind);
        setQuery('');
        setPinnedLink({ kind: repositoryFocus.kind, url: repositoryFocus.query, focus: repositoryFocus });
    }, [repositoryFocus, selectRepositoryKind, setQuery]);
    React.useEffect(() => {
        if (!pinnedItem) return;
        if (shownPinRequestRef.current !== pinRequest) {
            shownPinRequestRef.current = pinRequest;
            showItem(referencePickerItemKey(pinnedItem));
        }
        const focus = useSourceBoardStore.getState().repositoryFocus;
        if (!repositoryDiscoveryPending && pinnedLink?.focus && focus === pinnedLink.focus) useSourceBoardStore.getState().clearRepositoryFocus();
    }, [pinRequest, pinnedItem, pinnedLink, repositoryDiscoveryPending, showItem]);
    const pinnedLinkStatus = asksOutside ? pinnedOutside.status : pinnedLookup.status;
    React.useEffect(() => {
        if (allRepositories === null && pinnedLinkFolder.status !== 'ready') return;
        if (!pinnedLink || pinnedLinkStatus === 'loading' || pinnedReference) return;
        void openExternalUrl(pinnedLink.url);
        const focus = useSourceBoardStore.getState().repositoryFocus;
        if (pinnedLink.focus && focus === pinnedLink.focus) useSourceBoardStore.getState().clearRepositoryFocus();
        setPinnedLink(null);
    }, [allRepositories, pinnedLink, pinnedLinkFolder.status, pinnedLinkStatus, pinnedReference]);
    const currentDirectory = useEffectiveDirectory();
    const worktreesByProject = useSessionWorktreeStore((state) => state.availableWorktreesByProject);
    const [worktreeRequest, setWorktreeRequest] = React.useState<
        | { project: SourceBoardProject; selection: ReferencePickerSelection; onTopOf?: undefined }
        | { project: SourceBoardProject; selection?: undefined; onTopOf: string }
        | null
    >(null);
    const openStackLayer = React.useCallback((layer: PullRequestStackLayer) => {
        setPinRequest((request) => request + 1);
        setPinnedLink({ kind: 'pull', url: layer.url });
    }, []);

    const actionPath = project ? normalizeProjectPath(project.path) : null;
    const actionProject: SourceBoardProject | null = project && actionPath ? { id: project.id, path: actionPath } : null;
    // An item of a repository under a root that is not one: the project itself is no repository to branch from.
    const readsNestedRepository = allRepositories !== null || (actionPath !== null && directory !== null && directory !== actionPath);
    // An item is read and acted on through the folder it came from: its repository's, across several.
    const readFolder = itemDirectory(previewItem, directory);
    const actionContext = useRepositoryReadContext(readFolder);
    const boundContext: SourceControlReadContext | null = actionContext && actionContext !== 'missing' ? actionContext : null;
    const previewLinked = previewItem?.source === 'repository' && previewItem.reference.linked === true;
    const readContext = React.useMemo(() => (boundContext && previewLinked ? { ...boundContext, linked: true as const } : boundContext), [boundContext, previewLinked]);
    const context: SourceControlReadContext | null = previewLinked ? null : boundContext;

    const projectOwnsDirectory = React.useCallback((candidate: string | undefined) => {
        if (!candidate || !project) return false;
        return resolveProjectForSessionDirectory(projects, worktreesByProject, candidate)?.id === project.id;
    }, [project, projects, worktreesByProject]);

    const title = t(`sourceBoard.list.repository.${browser.term}`, { provider: browser.descriptor.label });
    const previewDescriptor = useSourceControlProvider(previewItem?.source === 'repository' ? previewItem.reference.provider : null);
    const kindDescriptor = useSourceControlProvider(kinds.repository.provider);
    const repositoryTerm = kinds.repository.provider ? kindDescriptor.terminology.changeRequest : browser.term;
    const repositoryDiscussions = kinds.repository.provider ? kindDescriptor.features.discussions : browser.discussions;


    const { refreshRepositoryDetail, list: { retry: retryList } } = browser;
    const refreshRepositoryItem = React.useCallback(
        () => Promise.all([refreshRepositoryDetail(), retryList()]).then(() => undefined),
        [refreshRepositoryDetail, retryList],
    );
    const latestPull = previewItem?.source === 'repository' && browser.repositoryLatestDetail.status === 'ready'
        ? browser.repositoryLatestDetail.value.pull
        : null;
    const previewPullStatus = previewItem?.source === 'repository' && previewItem.reference.kind === 'pull'
        ? readyValue(browser.pullStatusOf(previewItem.reference, previewItem.directory))
        : null;
    const actions = previewItem ? (
        <SourceBoardActions
            item={previewItem}
            project={actionProject}
            context={readContext}
            onStartWorktree={(target, selection) => setWorktreeRequest({ project: target, selection })}
            onChanged={refreshRepositoryItem}
            branchWriteAccess={readyValue(browser.repositoryDetail)?.branchWriteAccess}
            onLeave={onLeave}
            worktreeAvailable={!readsNestedRepository && !previewLinked}
            stack={previewItem?.source === 'repository' && browser.repositoryDetail.status === 'ready' ? browser.repositoryDetail.value.pull?.stack ?? null : null}
            onStartOnTop={actionProject && !previewLinked ? (pull) => setWorktreeRequest({ project: actionProject, onTopOf: pull.head }) : undefined}
            submitRequirements={latestPull?.submitRequirements}
            submitRequirementsUnreadable={previewItem?.source === 'repository' && browser.repositoryLatestDetail.status === 'error'}
            mergeable={previewPullStatus?.mergeable ?? null}
        />
    ) : null;

    const attachments = usePullAttachments(previewItem?.source === 'repository' ? previewItem.reference : null);

    const [checksOpenFor, setChecksOpenFor] = React.useState<string | null>(null);
    const previewPull = previewItem?.source === 'repository' && previewItem.reference.kind === 'pull' ? previewItem.reference : null;
    const previewKey = previewItem ? referencePickerItemKey(previewItem) : null;
    const checksDialog = previewPull && readContext ? (
        <SourceBoardChecksDialog
            pull={previewPull}
            context={readContext}
            open={checksOpenFor !== null && checksOpenFor === previewKey}
            onOpenChange={(open) => setChecksOpenFor(open ? previewKey : null)}
            onAttachFailed={attachments.attachFailedChecks}
        />
    ) : null;

    const previewDiscussion = previewItem?.source === 'repository' && previewItem.reference.kind === 'discussion' && browser.repositoryDetail.status === 'ready'
        ? browser.repositoryDetail.value.discussion
        : undefined;

    const writableReference = previewItem?.source === 'repository' && context ? { context, reference: previewItem.reference } : null;
    const saveText = writableReference ? async (input: { title: string; body: string }) => {
        await updateRepositoryItemText(sourceControl, writableReference.context, writableReference.reference, input);
        await refreshRepositoryItem();
    } : undefined;
    const threadActions = useThreadActions(previewItem?.source === 'repository' ? previewItem.reference : null, context, refreshRepositoryItem);
    const commentActions: ReferenceCommentActions | undefined = writableReference && previewItem?.source === 'repository' && previewItem.reference.linked !== true ? {
        update: async (comment, body) => {
            if (!comment.id) return;
            await updateRepositoryComment(sourceControl, writableReference.context, writableReference.reference, { id: comment.id }, body);
            await refreshRepositoryItem();
        },
        remove: async (comment) => {
            if (!comment.id) return;
            await deleteRepositoryComment(sourceControl, writableReference.context, writableReference.reference, { id: comment.id });
            await refreshRepositoryItem();
        },
    } : undefined;
    const refreshFromHost = async () => {
        if (context && previewItem?.source === 'repository') {
            const { sourceRepo, number } = previewItem.reference;
            const item = { owner: sourceRepo.owner, repo: sourceRepo.repo, number };
            await sourceControl.refreshProviderReads(context, { item }).catch(() => undefined);
            forgetRepositoryPullStatus(item);
        }
        await refreshRepositoryItem();
    };

    const listContextValue = useRepositoryReadContext(allRepositories?.[0] ?? directory);
    const listContext = listContextValue && listContextValue !== 'missing' ? listContextValue : null;
    const [listRefreshing, setListRefreshing] = React.useState(false);
    const refreshList = async () => {
        if (listRefreshing) return;
        setListRefreshing(true);
        try {
            if (listContext) await sourceControl.refreshProviderReads(listContext, { lists: true }).catch(() => undefined);
            forgetRepositoryPullStatuses();
            await retryList();
        } finally {
            setListRefreshing(false);
        }
    };
    const listRefreshButton = (
        <Button
            type="button"
            variant="outline"
            size="sm"
            className={cn('shrink-0 px-0', isMobile ? 'size-8' : 'size-7')}
            aria-label={t('sourceBoard.list.refresh')}
            title={t('sourceBoard.list.refresh')}
            disabled={listRefreshing}
            onClick={() => void refreshList()}
        >
            <Icon name="refresh" className={cn('size-4', listRefreshing && 'animate-spin')} />
        </Button>
    );

    const pinnedDiscoveryError = pinnedLink !== null && allRepositories === null && pinnedLinkFolder.status === 'failed' ? (
        <div role="status" className="flex flex-col items-center justify-center gap-3 p-4 text-center typography-meta text-muted-foreground">
            <span>{t('gitView.empty.discoverFailed')}</span>
            <Button size="sm" variant="outline" onClick={pinnedLinkFolder.retry}>
                {t('gitView.empty.retryDiscovery')}
            </Button>
        </div>
    ) : null;
    const preview = pinnedDiscoveryError ?? (
        <ReferencePreview
            item={previewItem}
            directory={itemDirectory(previewItem, browser.directory)}
            pullStatus={previewItem?.source === 'repository' ? browser.pullStatusOf(previewItem.reference, previewItem.directory) : IDLE_PULL_STATUS}
            repositoryDetail={browser.repositoryDetail}
            purpose="attach"
            pinned={!isMobile}
            includeDiff={false}
            onIncludeDiffChange={() => undefined}
            now={browser.now}
            footer={actions}
            onOpenStackLayer={openStackLayer}
            revisionChoice={latestPull?.revisions ? { revisions: latestPull.revisions, selected: browser.previewRevision, onSelect: browser.selectPreviewRevision } : undefined}
            onOpenChecks={previewPull && readContext ? () => setChecksOpenFor(previewKey) : undefined}
            onRefresh={previewItem?.source === 'repository' && readContext ? refreshFromHost : undefined}
            onSaveText={saveText}
            threadActions={threadActions}
            commentActions={commentActions}
            stateMenu={previewItem?.source === 'repository' && context
                && canChangeReferenceState(previewItem.reference, readyValue(browser.repositoryDetail)) ? (
                <SourceBoardStateMenuItems item={previewItem} context={context} writeAccess={readyValue(browser.repositoryDetail)?.writeAccess} onChanged={refreshRepositoryItem} />
            ) : undefined}
            commentAttachments={previewItem?.source === 'repository'
                ? { onAttach: attachments.attachComment, onAttachAll: attachments.attachComments }
                : undefined}
            labelsControl={previewItem?.source === 'repository' && context ? (
                <SourceBoardLabels
                    key={referencePickerItemKey(previewItem)}
                    reference={previewItem.reference}
                    context={context}
                    onWritten={browser.labelsWritten}
                    onChanged={refreshRepositoryItem}
                />
            ) : undefined}
            assigneesControl={previewItem?.source === 'repository' && previewItem.reference.kind === 'issue' && previewItem.reference.linked !== true && context ? <SourceBoardAssignees key={referencePickerItemKey(previewItem)} issue={previewItem.reference} detail={browser.repositoryDetail} writeAccess={readyValue(browser.repositoryDetail)?.writeAccess} context={context} onChanged={refreshRepositoryItem} sheet={isMobile} /> : undefined}
            reviewersControl={previewItem?.source === 'repository' && previewItem.reference.kind === 'pull' && context ? (
                <SourceBoardReviewerPicker
                    key={referencePickerItemKey(previewItem)}
                    pull={previewItem.reference}
                    detail={browser.repositoryDetail}
                    context={context}
                    onChanged={refreshRepositoryItem}
                />
            ) : undefined}
            reply={previewItem?.source === 'repository' && context && previewDiscussion?.canComment !== false ? (
                <SourceBoardReply
                    key={referencePickerItemKey(previewItem)}
                    reference={previewItem.reference}
                    context={context}
                    onRefresh={refreshRepositoryItem}
                    voteLabels={latestPull?.voteLabels}
                    latestRevision={latestPull?.revisions?.at(-1)?.sha}
                    onLatestRevision={browser.previewRevision === null}
                />
            ) : undefined}
            pullLinks={previewItem?.source === 'repository' && previewItem.reference.kind === 'pull' && actionProject && context ? (
                <SourceBoardPullLinks
                    pull={previewItem.reference}
                    project={actionProject}
                    repository={readFolder}
                    context={context}
                    projectOwnsDirectory={projectOwnsDirectory}
                    currentDirectory={currentDirectory}
                    onLeave={onLeave}
                    revision={browser.previewRevision}
                />
            ) : null}
        />
    );

    const boardRef = React.useRef<HTMLDivElement>(null);
    const [narrow, setNarrow] = React.useState(false);
    const [listOpen, setListOpen] = React.useState(false);
    React.useLayoutEffect(() => {
        const board = boardRef.current;
        if (!board) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry) setNarrow(entry.contentRect.width < NARROW_BOARD_WIDTH);
        });
        observer.observe(board);
        return () => observer.disconnect();
    }, []);
    const listDropdown = narrow && listOpen;

    const list = (
        <ReferenceBrowserList
            browser={browser}
            label={title}
            multiselectable={false}
            onOpenSettings={openIntegrationsSettings}
            onShow={() => setListOpen(false)}
            notice={browser.across && directory ? <SourceBoardAcrossNote leftOut={browser.leftOut} root={directory} askedProvider={browser.acrossProvider} /> : null}
        />
    );
    const search = (
        <ReferenceBrowserSearch
            browser={browser}
            trailing={listRefreshButton}
            onKeyDown={(event) => {
                if (narrow) {
                    if (event.key === 'Enter' || event.key === 'Escape') {
                        if (listOpen && event.key === 'Escape') event.stopPropagation();
                        setListOpen(false);
                    } else if (event.key.length === 1 || event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Backspace') {
                        setListOpen(true);
                    }
                }
                browser.handleNavigationKey(event);
            }}
        />
    );
    const itemLabel = previewItem?.source === 'repository'
        ? referenceNumberLabel(previewItem.reference, previewDescriptor)
        : t('sourceBoard.list.choose');
    const itemIcon = REPOSITORY_KIND_ICONS[browser.repositoryKind];
    const itemTrigger = (
        <button
            type="button"
            className={cn(dropdownTriggerVariants(), 'shrink-0 gap-1.5')}
            aria-expanded={listDropdown}
            aria-label={t('sourceBoard.list.toggleAria', { item: itemLabel })}
            data-popup-open={listDropdown ? '' : undefined}
            onClick={() => setListOpen((open) => !open)}
        >
            <Icon name={itemIcon} className="size-3.5" />
            <span className="tabular-nums">{itemLabel}</span>
            <Icon name="arrow-down-s" className="size-4 opacity-70" />
        </button>
    );

    const worktreeDialog = (
        <NewWorktreeDialog
            open={worktreeRequest !== null}
            onOpenChange={(next) => { if (!next) setWorktreeRequest(null); }}
            project={worktreeRequest?.project}
            initialSelection={worktreeRequest?.selection}
            initialSourceBranch={worktreeRequest?.onTopOf}
            onWorktreeCreated={(worktreePath) => {
                useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: worktreePath, preserveDirectoryOverride: true });
                onLeave?.();
            }}
        />
    );

    const kindItems = repositoryKindTabs(t, repositoryTerm, repositoryDiscussions).map((tab) => ({ ...tab, icon: <Icon name={tab.icon} className="size-3.5" /> }));
    const kindSwitch = (
        <div className={isMobile ? 'w-full' : 'shrink-0'}>
            <SortableTabsStrip
                items={kindItems}
                activeId={browser.repositoryKind}
                onSelect={(id) => {
                    browser.selectRepositoryKind(repositoryKindOfTab(id));
                }}
                variant="active-pill"
                layoutMode={isMobile ? 'fit' : 'scrollable'}
                intrinsicWidth={!isMobile}
                iconOnly={narrow}
                activePillButtonClassName={isMobile ? undefined : narrow ? 'px-2.5' : 'px-3'}
            />
        </div>
    );

    const listWidth = useSourceBoardStore((state) => state.listWidth);
    const splitRef = React.useRef<HTMLDivElement>(null);
    const listRef = React.useRef<HTMLDivElement>(null);
    const inPreview = isMobile && Boolean(browser.mobilePreviewKey && previewItem);
    const mobileScrollRef = usePreviewReturnScroll(inPreview ? browser.mobilePreviewKey : null);
    const [resizing, setResizing] = React.useState(false);
    const clampWidth = (width: number) => {
        const max = Math.max(LIST_MIN_WIDTH, (splitRef.current?.clientWidth ?? 0) * LIST_MAX_FRACTION);
        return Math.min(max, Math.max(LIST_MIN_WIDTH, width));
    };
    const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = listRef.current?.offsetWidth ?? LIST_MIN_WIDTH;
        setResizing(true);
        const onMove = (move: PointerEvent) => useSourceBoardStore.getState().setListWidth(clampWidth(startWidth + (move.clientX - startX)));
        const onUp = () => {
            setResizing(false);
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    };
    const resizeWithKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const step = event.shiftKey ? 40 : 10;
        const delta = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        if (delta === 0) return;
        event.preventDefault();
        useSourceBoardStore.getState().setListWidth(clampWidth((listRef.current?.offsetWidth ?? LIST_MIN_WIDTH) + delta));
    };

    if (isMobile) {
        return (
            <>
                {inPreview ? (
                    <MobileBoardHeader onBack={browser.closeMobilePreview}>
                        <h2 className="truncate px-1 typography-ui-label tabular-nums text-foreground">{itemLabel}</h2>
                    </MobileBoardHeader>
                ) : (
                    <>
                        <MobileBoardHeader onClose={onClose}>{scopePicker}</MobileBoardHeader>
                        <div className="flex shrink-0 flex-col gap-2 border-b border-border/60 px-3 py-2">
                            {kindSwitch}
                            {search}
                        </div>
                    </>
                )}
                {/* A crash below keeps the header, the only way to close the page on iOS. */}
                <ErrorBoundary>
                    <ScrollableOverlay ref={mobileScrollRef} outerClassName="min-h-0 flex-1" className={inPreview ? 'px-4 py-3' : undefined} disableHorizontal>
                        {inPreview ? preview : list}
                    </ScrollableOverlay>
                </ErrorBoundary>
                {worktreeDialog}
                {checksDialog}
            </>
        );
    }

    return (
        <div ref={boardRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-2 py-2.5">
                {kindSwitch}
                {scopePicker}
                {narrow ? itemTrigger : null}
                {narrow ? <div className="flex min-w-[20rem] flex-1">{search}</div> : search}
            </div>
            {narrow ? (
                <div className="relative min-h-0 flex-1">
                    {preview}
                    {listDropdown ? (
                        <>
                            <div className="absolute inset-0 z-10" aria-hidden onClick={() => setListOpen(false)} />
                            <div className="oc-glass-popover oc-glass-floating absolute inset-x-2 top-1 z-20 flex h-[min(28rem,75%)] flex-col overflow-hidden rounded-xl">
                                <ScrollableOverlay outerClassName="min-h-0 flex-1" disableHorizontal>
                                    {list}
                                </ScrollableOverlay>
                            </div>
                        </>
                    ) : null}
                </div>
            ) : (
                <div ref={splitRef} className="flex min-h-0 flex-1">
                    <div className="min-h-0 min-w-[min(280px,50%)] max-w-[60%] shrink-0" style={{ width: listWidth ?? '41.666%' }} ref={listRef}>
                        <ScrollableOverlay outerClassName="h-full min-h-0" disableHorizontal>
                            {list}
                        </ScrollableOverlay>
                    </div>
                    <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={t('sourceBoard.list.resize')}
                        tabIndex={0}
                        onPointerDown={startResize}
                        onKeyDown={resizeWithKeys}
                        className={cn(
                            'relative w-px shrink-0 cursor-col-resize bg-border/60',
                            "before:absolute before:inset-y-0 before:-inset-s-1.5 before:-inset-e-1.5 before:content-['']",
                            'hover:bg-interactive-selection focus-visible:bg-interactive-selection focus-visible:outline-none',
                            resizing && 'bg-interactive-selection',
                        )}
                    />
                    <div className="min-h-0 min-w-0 flex-1">{preview}</div>
                </div>
            )}
            {worktreeDialog}
            {checksDialog}
        </div>
    );
};
