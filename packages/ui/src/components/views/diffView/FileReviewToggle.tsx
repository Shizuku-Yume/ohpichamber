import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';

export const FileReviewToggle = React.memo(function FileReviewToggle({ path, reviewed, toggle, advance = false }: {
    path: string;
    reviewed: boolean;
    toggle: (path: string, advance: boolean) => void;
    advance?: boolean;
}) {
    const { t } = useI18n();
    const action = t(reviewed ? 'sessions.sidebar.session.menu.markUnread' : 'sessions.sidebar.session.menu.markRead');
    return (
        <Button
            variant="ghost"
            size="xs"
            className="shrink-0"
            aria-label={`${action}: ${path}`}
            title={action}
            aria-pressed={reviewed}
            onClick={(event) => {
                event.stopPropagation();
                toggle(path, advance);
            }}
        >
            <Icon name={reviewed ? 'checkbox' : 'checkbox-blank'} className={reviewed ? 'size-4 text-primary' : 'size-4 text-muted-foreground'} />
        </Button>
    );
});
