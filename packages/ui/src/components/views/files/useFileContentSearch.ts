import React from 'react';

import type {
  FileContentSearchMatch,
  FileContentSearchQuery,
  FileContentSearchOutcome,
  FileContentSearchStop,
} from '@/lib/api/types';

const FILE_CONTENT_SEARCH_LIMIT = 200;

export const fileContentMatchKey = (match: FileContentSearchMatch): string => `${match.path}:${match.line}:${match.column}`;

export type FileContentSearchState =
  | { status: 'idle' }
  | { status: 'searching' }
  | { status: 'results'; matches: FileContentSearchMatch[]; stopped: FileContentSearchStop | null }
  | { status: 'invalid-pattern'; message: string }
  | { status: 'unavailable' }
  | { status: 'failed'; message: string };

type Options = {
  searchContents: ((payload: FileContentSearchQuery) => Promise<FileContentSearchOutcome>) | undefined;
  directory: string;
  query: string;
  regex: boolean;
  includeHidden: boolean;
  respectGitignore: boolean;
  active: boolean;
};

const IDLE: FileContentSearchState = { status: 'idle' };
const SEARCHING: FileContentSearchState = { status: 'searching' };

export const useFileContentSearch = ({
  searchContents,
  directory,
  query,
  regex,
  includeHidden,
  respectGitignore,
  active,
}: Options): FileContentSearchState => {
  const request = React.useMemo(() => active && searchContents && directory && query.trim()
    ? { searchContents, directory, query, regex, includeHidden, respectGitignore }
    : null, [active, directory, includeHidden, query, regex, respectGitignore, searchContents]);
  const [answer, setAnswer] = React.useState<{ request: typeof request; state: FileContentSearchState } | null>(null);

  React.useEffect(() => {
    if (!request) {
      setAnswer(null);
      return;
    }

    const abort = new AbortController();
    const { searchContents: search, ...options } = request;
    search({ ...options, limit: FILE_CONTENT_SEARCH_LIMIT, signal: abort.signal })
      .then((outcome) => {
        if (abort.signal.aborted) return;
        setAnswer({ request, state: outcome.status === 'ok'
          ? { status: 'results', matches: outcome.matches, stopped: outcome.stopped }
          : outcome });
      })
      .catch((error) => {
        if (abort.signal.aborted) return;
        setAnswer({ request, state: { status: 'failed', message: error instanceof Error ? error.message : String(error) } });
      });

    return () => abort.abort();
  }, [request]);

  if (!request) return IDLE;
  return answer?.request === request ? answer.state : SEARCHING;
};
