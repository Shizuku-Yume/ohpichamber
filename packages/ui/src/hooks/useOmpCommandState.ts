import React from 'react';
import {
  fetchOmpCommandState,
  installOmpCommand,
  removeOmpCommand,
  type OmpCommandState,
} from '@/lib/api/omp-command';

type OmpCommandRowState =
  | { readonly status: 'loading' }
  | { readonly status: 'unavailable' }
  | { readonly status: 'ready'; readonly state: OmpCommandState };

interface OmpCommandController {
  readonly row: OmpCommandRowState;
  readonly pending: 'install' | 'remove' | null;
  readonly install: () => Promise<OmpCommandState>;
  readonly remove: () => Promise<OmpCommandState>;
}

export const useOmpCommandState = (): OmpCommandController => {
  const [row, setRow] = React.useState<OmpCommandRowState>({ status: 'loading' });
  const [pending, setPending] = React.useState<'install' | 'remove' | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    void fetchOmpCommandState()
      .then((state) => {
        if (!cancelled) setRow({ status: 'ready', state });
      })
      .catch(() => {
        if (!cancelled) setRow({ status: 'unavailable' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const run = React.useCallback(async (action: 'install' | 'remove'): Promise<OmpCommandState> => {
    setPending(action);
    try {
      const state = action === 'install' ? await installOmpCommand() : await removeOmpCommand();
      setRow({ status: 'ready', state });
      return state;
    } finally {
      setPending(null);
    }
  }, []);

  return {
    row,
    pending,
    install: () => run('install'),
    remove: () => run('remove'),
  };
};
