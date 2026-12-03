import { isBoolean } from '../shared/object-guards.js';

type SessionWorkResponseFields = { sessionWorkIncludesPinned: boolean };

export const sessionWorkResponseFields = ({ sessionWorkIncludesPinned }: { sessionWorkIncludesPinned?: unknown }): SessionWorkResponseFields => ({
      sessionWorkIncludesPinned: isBoolean(sessionWorkIncludesPinned) ? sessionWorkIncludesPinned : false,
});
