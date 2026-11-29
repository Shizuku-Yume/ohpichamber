import * as React from 'react';

import type { Label } from '@/lib/api/types';

import { useRepositoryLabelReader } from '@/components/references/useRepositoryLabelReader';

export type RepositoryLabelChoices =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'unsupported' }
  | { status: 'ready'; items: Label[] };

const UNSUPPORTED_READ = 'SOURCE_CONTROL_CAPABILITY_UNSUPPORTED';

const NO_LABELS: Label[] = [];

export function useRepositoryLabelChoices(directory: string | null) {
  const [choices, setChoices] = React.useState<RepositoryLabelChoices>({ status: 'loading' });
  const { ready, supported, read } = useRepositoryLabelReader(true, directory);

  const readRef = React.useRef(read);
  React.useEffect(() => { readRef.current = read; }, [read]);
  React.useEffect(() => {
    if (!ready || !supported) return;
    let current = true;
    setChoices({ status: 'loading' });
    void readRef.current().then(
      (items) => { if (current) setChoices({ status: 'ready', items }); },
      (error: Error) => {
        if (!current) return;
        setChoices('code' in error && error.code === UNSUPPORTED_READ ? { status: 'unsupported' } : { status: 'error', message: error.message });
      },
    );
    return () => { current = false; };
  }, [directory, ready, supported]);

  const listed = choices.status === 'ready' ? choices.items : NO_LABELS;
  return { hidden: !supported || choices.status === 'unsupported', choices, listed };
}
