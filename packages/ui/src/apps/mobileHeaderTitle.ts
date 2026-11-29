export const resolveMobileHeaderLabel = ({
  runOverviewKey,
  runTitle,
  liveSessionTitle,
  globalSessionTitle,
  currentSessionId,
  untitledLabel,
  draftLabel,
}: {
  runOverviewKey: string | null;
  runTitle: string | null;
  liveSessionTitle: string | null;
  globalSessionTitle: string | null;
  currentSessionId: string | null;
  untitledLabel: string;
  draftLabel: string;
}): string => (runOverviewKey ? runTitle : null)
  || liveSessionTitle
  || globalSessionTitle
  || (currentSessionId ? untitledLabel : draftLabel);
