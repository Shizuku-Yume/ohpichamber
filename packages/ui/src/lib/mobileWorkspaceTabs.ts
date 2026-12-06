import { isCapacitorApp } from '@/lib/platform';

const ALL_BUILT_IN_MOBILE_WORKSPACE_TABS = ['status', 'changes', 'files', 'terminal', 'preview', 'notes'] as const;

export type BuiltInMobileWorkspaceTab = (typeof ALL_BUILT_IN_MOBILE_WORKSPACE_TABS)[number];

const builtInMobileWorkspaceTabs = (): readonly BuiltInMobileWorkspaceTab[] => (
  isCapacitorApp() ? ALL_BUILT_IN_MOBILE_WORKSPACE_TABS : ALL_BUILT_IN_MOBILE_WORKSPACE_TABS.filter((id) => id !== 'preview')
);
export type MobileWorkspaceTab = OrderedMobileWorkspaceTab | 'pages';

type OrderedMobileWorkspaceTab = BuiltInMobileWorkspaceTab;

const isBuiltInMobileWorkspaceTab = (id: string): id is BuiltInMobileWorkspaceTab =>
  (builtInMobileWorkspaceTabs() as readonly string[]).includes(id);

export const orderMobileWorkspaceTabs = (
  order: readonly string[],
): OrderedMobileWorkspaceTab[] => {
  const ordered = order.filter(isBuiltInMobileWorkspaceTab).filter((id, index, all) => all.indexOf(id) === index);
  const builtIns = builtInMobileWorkspaceTabs();
  builtIns.forEach((id, index) => {
    if (ordered.includes(id)) return;
    const followers = builtIns.slice(index + 1)
      .map((next) => ordered.indexOf(next))
      .filter((position) => position >= 0);
    ordered.splice(followers.length > 0 ? Math.min(...followers) : ordered.length, 0, id);
  });
  return ordered;
};

export const shownMobileWorkspaceTabs = (
  order: readonly string[],
  hidden: readonly string[],
): OrderedMobileWorkspaceTab[] => {
  const all = orderMobileWorkspaceTabs(order);
  const shown = all.filter((id) => !hidden.includes(id));
  return shown.length > 0 ? shown : all;
};

export const stripMobileWorkspaceTabs = (
  order: readonly string[],
  hidden: readonly string[],
  active: MobileWorkspaceTab,
): MobileWorkspaceTab[] => {
  const shown = shownMobileWorkspaceTabs(order, hidden);
  if (shown.some((id) => id === active)) return shown;
  return orderMobileWorkspaceTabs(order).filter((id) => id === active || shown.includes(id));
};

export const withReceivedPagesTab = (tabs: readonly MobileWorkspaceTab[]): MobileWorkspaceTab[] => {
  const next: MobileWorkspaceTab[] = tabs.filter((id) => id !== 'pages');
  next.splice(next.indexOf('status') + 1, 0, 'pages');
  return next;
};

type MobileWorkspaceRequest =
  | { tab: Exclude<MobileWorkspaceTab, 'changes'> }
  | { tab: 'changes'; commit?: { directory: string } };

type MobileWorkspaceOpener = (request: MobileWorkspaceRequest) => void;

let workspaceOpener: MobileWorkspaceOpener | null = null;

export const connectMobileWorkspaceOpener = (opener: MobileWorkspaceOpener): (() => void) => {
  workspaceOpener = opener;
  return () => {
    if (workspaceOpener === opener) workspaceOpener = null;
  };
};

export const openMobileWorkspace = (request: MobileWorkspaceRequest): boolean => {
  if (!workspaceOpener) return false;
  workspaceOpener(request);
  return true;
};
