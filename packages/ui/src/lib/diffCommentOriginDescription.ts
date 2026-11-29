import { readSourceControlProvider } from '@/lib/source-control/providerLookup';
import { shortHash, type DiffCommentOrigin } from './diffCommentOrigin';

const changeRequestReference = (origin: Extract<DiffCommentOrigin, { kind: 'change-request' }>) => (
    origin.provider === 'gitlab' ? `!${origin.number}` : `#${origin.number}`
);

export function describeDiffCommentOrigin(origin: DiffCommentOrigin): string {
    switch (origin.kind) {
        case 'working-tree':
            return origin.staged
                ? 'in the staged changes, not committed yet'
                : 'in the uncommitted changes in the working tree';
        case 'turn':
            return 'in the changes an agent turn made, as recorded for that turn (the files may have changed since)';
        case 'commit':
            return `in commit ${shortHash(origin.hash)}`;
        case 'branch':
            return `in the changes of branch \`${origin.headRef}\` compared with \`${origin.baseRef}\``;
        case 'change-request': {
            const descriptor = origin.provider ? readSourceControlProvider(origin.provider) : null;
            const noun = descriptor ? `${descriptor.label} ${descriptor.terminology.promptNoun}` : 'pull request';
            const repository = origin.repository ? ` in ${origin.repository}` : '';
            const revision = origin.revision ? ` at commit ${shortHash(origin.revision)}` : '';
            return `in ${noun} ${changeRequestReference(origin)}${repository}${revision}`;
        }
    }
}
