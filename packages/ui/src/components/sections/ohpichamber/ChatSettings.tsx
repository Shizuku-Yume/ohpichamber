import React from 'react';
import { SortableTabsStrip, type SortableTabsStripItem } from '@/components/ui/sortable-tabs-strip';
import { SettingsNewBadge } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { chatSettingsTabAnchors, useChatSettingsTabStore, type ChatSettingsTab } from './chatSettingsTabs';
import { MessagesTab } from './ChatSettings/MessagesTab';
import { ComposerTab } from './ChatSettings/ComposerTab';
import { AssistanceTab } from './ChatSettings/AssistanceTab';

export const ChatSettings: React.FC = () => {
  const { t } = useI18n();
  const tab = useChatSettingsTabStore((state) => state.tab);
  const setTab = useChatSettingsTabStore((state) => state.setTab);
  const tabs = React.useMemo<Array<SortableTabsStripItem & { id: ChatSettingsTab }>>(() => (
    (['messages', 'composer', 'assistance'] as const).map((id) => ({
      id,
      label: t(`settings.layout.chat.tab.${id}`),
      accessory: <SettingsNewBadge items={chatSettingsTabAnchors(id)} />,
    }))
  ), [t]);

  return (
    <>
      <div className="mb-8 flex min-w-0">
        <SortableTabsStrip
          items={tabs}
          activeId={tab}
          onSelect={(id) => {
            const next = tabs.find((item) => item.id === id);
            if (next) setTab(next.id);
          }}
          layoutMode="scrollable"
          intrinsicWidth
          variant="active-pill"
          pillSize="toolbar"
          className="flex-none max-w-full"
        />
      </div>
      {tab === 'messages' ? <MessagesTab /> : null}
      {tab === 'composer' ? <ComposerTab /> : null}
      {tab === 'assistance' ? <AssistanceTab /> : null}
    </>
  );
};
