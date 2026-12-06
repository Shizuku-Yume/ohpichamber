import type { SourceControlAPI } from '@/lib/api/types';

import { useSourceControlProviderSync } from '@/hooks/useSourceControlProviderSync';

export const useProviderSyncs = (
  sourceControl: Pick<SourceControlAPI, 'providers' | 'authInstances' | 'authStatus'>,
): void => {
  useSourceControlProviderSync(sourceControl);
};
