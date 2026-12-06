import { useQuotaProviderSync } from '@/hooks/useQuotaProviderSync';

export const useHostInvalidationSync = (): void => {
  useQuotaProviderSync();
};
