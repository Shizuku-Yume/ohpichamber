import type { OhPiChamberCallInput } from './ohPiChamberToolEnvelope';

/**
 * Whether the call worked on the chat's own project. A panel shows the chat's
 * project, so an entry from another one stays readable in the row without a
 * button that would open the wrong project's panel.
 */
export const isOwnProject = (call: OhPiChamberCallInput, directory: string): boolean => (
    !call.projectId && (!call.directory || call.directory === directory)
);
