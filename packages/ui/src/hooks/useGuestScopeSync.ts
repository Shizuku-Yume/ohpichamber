import React from 'react';

import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useProjectContextOwner } from '@/hooks/useProjectContextOwner';
import { setGuestScopePaths, toGuestScopePaths } from '@/lib/guests/folders';

export const useGuestScopeOf = (directory: string | null): readonly string[] => {
  const projectPath = useProjectContextOwner(directory)?.path ?? null;
  return React.useMemo(() => toGuestScopePaths([directory, projectPath]), [directory, projectPath]);
};

export const useGuestScopeSync = (): void => {
  const paths = useGuestScopeOf(useEffectiveDirectory() ?? null);
  React.useLayoutEffect(() => {
    setGuestScopePaths(paths);
  }, [paths]);
};
