import React from 'react';
import { cn } from '@/lib/utils';
import { useWaitingBlink } from '@/hooks/useDurationTicker';

export const StatusDot: React.FC<{ className: string; waiting?: boolean }> = ({ className, waiting = false }) => {
  const blink = useWaitingBlink(waiting);
  return <span className={cn('size-1.5 shrink-0 rounded-full', className, blink)} />;
};
