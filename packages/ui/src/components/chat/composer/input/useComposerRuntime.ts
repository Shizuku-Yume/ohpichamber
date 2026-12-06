import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';

export function useComposerRuntime() {
    const { files: runtimeFiles, git: runtimeGit } = useRuntimeAPIs();

    return {
        runtimeFiles, runtimeGit,
    };
}
