import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';



export function useComposerRuntime() {
    const { files: runtimeFiles, git: runtimeGit, trackers: runtimeTrackers } = useRuntimeAPIs();

    return {
        runtimeFiles, runtimeGit, runtimeTrackers,
    };
}
