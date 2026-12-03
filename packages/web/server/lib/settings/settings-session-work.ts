type SessionWorkResponseFields = { sessionWorkIncludesPinned: boolean };

export const sessionWorkResponseFields = ({ sessionWorkIncludesPinned }: { sessionWorkIncludesPinned?: unknown }): SessionWorkResponseFields => ({
      sessionWorkIncludesPinned: typeof sessionWorkIncludesPinned === 'boolean' ? sessionWorkIncludesPinned : false,
});
