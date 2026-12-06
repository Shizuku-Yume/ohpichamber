
import { z } from 'zod';
import { sourceControlProviderIdSchema } from '@/lib/source-control/providerId';
import type { SourceControlProvider } from '@/lib/source-control/types';
import type { WalkthroughSource, WalkthroughTarget } from '@/lib/walkthrough/types';
import { readSourceControlProvider } from '@/lib/source-control/providerLookup';

export const diffCommentOriginSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('working-tree'), staged: z.boolean().optional() }),
    z.object({ kind: z.literal('turn'), turnId: z.string().min(1).optional() }),
    z.object({ kind: z.literal('commit'), hash: z.string().min(1), directory: z.string().min(1).optional() }),
    z.object({ kind: z.literal('branch'), baseRef: z.string().min(1), headRef: z.string().min(1), directory: z.string().min(1).optional() }),
    z.object({
        kind: z.literal('change-request'),
        directory: z.string().min(1).optional(),
        provider: sourceControlProviderIdSchema.optional(),
        number: z.number().int().positive(),
        repository: z.string().min(1).optional(),
        revision: z.string().min(1).optional(),
    }),
]);

export type DiffCommentOrigin = z.infer<typeof diffCommentOriginSchema>;

export const shortHash = (hash: string) => hash.slice(0, 10);

export const shortRef = (ref: string) => ref.replace(/^refs\/(?:heads|remotes)\//, '');

export function diffCommentOriginFromSource(
    source: WalkthroughSource | { kind: 'working-tree'; scope?: 'all' | 'staged' } | { kind: 'commit'; hash: string } | { kind: 'branch'; baseRef: string; headRef: string } | { kind: 'pr'; number: number; sourceRepo?: { owner: string; repo: string } | null; revision?: string } | null | undefined,
    changeRequest?: { provider?: SourceControlProvider | null; revision?: string | null },
    directory?: string | null,
): DiffCommentOrigin | undefined {
    if (!source) return undefined;
    const where = directory ? { directory } : {};
    switch (source.kind) {
        case 'working-tree':
            return { kind: 'working-tree', staged: source.scope === 'staged' ? true : undefined };
        case 'commit':
            return { kind: 'commit', hash: source.hash, ...where };
        case 'branch':
            return { kind: 'branch', baseRef: source.baseRef, headRef: source.headRef, ...where };
        case 'pr': {
            const repo = source.sourceRepo
                ? (source.sourceRepo.owner ? `${source.sourceRepo.owner}/${source.sourceRepo.repo}` : source.sourceRepo.repo)
                : undefined;
            return {
                kind: 'change-request',
                provider: changeRequest?.provider ?? undefined,
                number: source.number,
                repository: repo,
                revision: source.revision ?? changeRequest?.revision ?? undefined,
                ...where,
            };
        }
    }
}

/** The origin of a walkthrough target, when it compares something other than uncommitted changes. */
export const diffCommentOriginFromWalkthroughTarget = (
    target: WalkthroughTarget | null | undefined,
    changeRequest?: { provider?: SourceControlProvider | null; revision?: string | null },
): DiffCommentOrigin | undefined => (
    target
        ? diffCommentOriginFromSource(
            target.source,
            'context' in target ? { provider: target.context.provider } : changeRequest,
        )
        : undefined
);

/** Identity for matching drafts to the surface they were written on. */
export function diffCommentOriginKey(origin: DiffCommentOrigin | undefined): string {
    if (!origin) return '';
    switch (origin.kind) {
        case 'working-tree':
            return origin.staged ? 'worktree:staged' : 'worktree';
        case 'turn':
            return `turn:${origin.turnId ?? ''}`;
        case 'commit':
            return `commit:${origin.hash}`;
        case 'branch':
            return `branch:${shortRef(origin.baseRef)}...${shortRef(origin.headRef)}`;
        case 'change-request':
            return `cr:${origin.provider ?? ''}:${origin.repository ?? ''}:${origin.number}`;
    }
}

export function sameCommentOrigin(
    a: DiffCommentOrigin | undefined,
    b: DiffCommentOrigin | undefined,
): boolean {
    if (!a || !b) return a === b;
    if (a.kind === 'commit') return b.kind === 'commit' && a.hash === b.hash;
    if (a.kind === 'branch') {
        return b.kind === 'branch' && shortRef(a.baseRef) === shortRef(b.baseRef) && shortRef(a.headRef) === shortRef(b.headRef);
    }
    if (a.kind === 'working-tree') return b.kind === 'working-tree' && Boolean(a.staged) === Boolean(b.staged);
    if (a.kind === 'turn') return b.kind === 'turn' && a.turnId === b.turnId;
    if (b.kind !== 'change-request') return false;
    return a.number === b.number
        && a.repository === b.repository
        && (!a.provider || !b.provider || a.provider === b.provider)
        && (!a.revision || !b.revision || a.revision === b.revision);
}

export const changeRequestMoved = (current: DiffCommentOrigin | undefined, recorded: DiffCommentOrigin): boolean => (
    current?.kind === 'change-request' && recorded.kind === 'change-request'
    && Boolean(current.revision && recorded.revision) && current.revision !== recorded.revision
    && sameCommentOrigin(current, { ...recorded, revision: undefined })
);

/** The host's own reference for a change request number: `!7` where merge requests live, `#7` elsewhere. */
export const changeRequestReference = (origin: Extract<DiffCommentOrigin, { kind: 'change-request' }>): string => {
    const prefix = origin.provider ? readSourceControlProvider(origin.provider).terminology.changeRequestPrefix : '#';
    return `${prefix}${origin.number}`;
};

function diffCommentOriginLabel(origin: DiffCommentOrigin): string | null {
    switch (origin.kind) {
        case 'working-tree':
        case 'turn':
            return null;
        case 'commit':
            return shortHash(origin.hash);
        case 'branch':
            return origin.headRef;
        case 'change-request':
            return changeRequestReference(origin);
    }
}

/** A file name as chips show it, with the diff it came from when not on disk: `app.ts (#5543)`. */
export function fileWithDiffCommentOrigin(file: string, origin: DiffCommentOrigin | undefined): string {
    const label = origin ? diffCommentOriginLabel(origin) : null;
    return label ? `${file} (${label})` : file;
}
