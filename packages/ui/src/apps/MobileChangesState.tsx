import React from 'react';
import { Icon } from '@/components/icon/Icon';

export const MobileChangesState: React.FC<{
 message: string;
 description?: string;
 loading?: boolean;
 icon?: boolean;
}> = ({ message, description, loading = false, icon = false }) => (
 <div className="flex h-full items-center justify-center px-6 text-center">
  <div className="flex max-w-sm flex-col items-center gap-2">
   {loading ? <Icon name="loader-4" className="size-5 animate-spin text-muted-foreground" /> : null}
   {icon ? <Icon name="git-branch" className="size-6 text-muted-foreground" /> : null}
   <p className="typography-ui-label font-semibold text-foreground">{message}</p>
   {description ? <p className="typography-meta text-muted-foreground">{description}</p> : null}
  </div>
 </div>
);
