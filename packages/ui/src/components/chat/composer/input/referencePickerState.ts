import type { RepositoryReferenceKind } from '@/lib/api/types';

export type ReferencePickerState = { source: 'repository'; kind?: RepositoryReferenceKind } | null;
