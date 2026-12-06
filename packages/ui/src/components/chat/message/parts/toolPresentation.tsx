import { Icon } from '@/components/icon/Icon';
import { toolPresentation } from '@/lib/toolPresentation';

export const getToolIcon = (toolName: string) => {
    const iconClass = 'h-3.5 w-3.5 flex-shrink-0';
    return <Icon name={toolPresentation(toolName).icon} className={iconClass} />;
};
