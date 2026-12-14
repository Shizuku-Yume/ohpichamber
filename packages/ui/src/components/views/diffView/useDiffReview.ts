import React from 'react';
import type { DiffData, FileEntry } from './types';

export function useDiffReview(
    files: readonly FileEntry[],
    revision: (file: FileEntry) => string | DiffData,
    navigate: (path: string) => void,
) {
    const [marks, setMarks] = React.useState(() => new Map<string, string | DiffData>());
    const reviewed = React.useMemo(() => {
        if (!marks.size) return marks;
        const valid = new Map<string, string | DiffData>();
        for (const file of files) {
            const saved = marks.get(file.path);
            if (saved !== undefined && saved === revision(file)) valid.set(file.path, saved);
        }
        return valid.size === marks.size ? marks : valid;
    }, [files, marks, revision]);
    if (reviewed !== marks) setMarks(reviewed);

    const toggle = React.useCallback((path: string, advance: boolean) => {
        const index = files.findIndex((file) => file.path === path);
        if (index < 0) return;
        const next = new Map(reviewed);
        const cleared = next.delete(path);
        if (!cleared) next.set(path, revision(files[index]));
        setMarks(next);
        if (!advance || cleared) return;
        for (let i = index + 1; i < files.length; i++) {
            if (!next.has(files[i].path)) {
                navigate(files[i].path);
                return;
            }
        }
    }, [files, navigate, reviewed, revision]);

    return React.useMemo(() => ({ reviewed, toggle }), [reviewed, toggle]);
}
