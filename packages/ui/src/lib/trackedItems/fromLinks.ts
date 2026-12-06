import type { TrackedThread, TrackedThreadKind } from './model';


export const repositoryThread = <Kind extends TrackedThreadKind>(
  kind: Kind,
  ref: { provider: string; instance: string; owner: string; repo: string; number: number },
): TrackedThread<Kind> => (
  { provider: ref.provider, instance: ref.instance, kind, owner: ref.owner, repo: ref.repo, number: ref.number }
);
