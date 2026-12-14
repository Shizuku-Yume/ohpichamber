import React from 'react';
import { toast } from '@/components/ui/toast';
import { useI18n } from '@/lib/i18n';
import { usePartLoadFailedNotice } from '@/lib/chunkLoadRecovery';
import { FieldDictationHost } from '@/components/dictation/FieldDictationHost';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { usePwaManifestSync } from '@/hooks/usePwaManifestSync';
import { useSettingsFileSync } from '../hooks/useSettingsFileSync';
import { useMessageQueueHoldSync } from '@/hooks/useMessageQueueHoldSync';
import { useSessionAutoCleanup } from '@/hooks/useSessionAutoCleanup';
import { useMergedWorktreeCleanup } from '@/hooks/useMergedWorktreeCleanup';
import { useWindowControlsOverlayLayout } from '@/hooks/useWindowControlsOverlayLayout';
import { markSessionViewed } from '@/sync/notification-store';
import { setExternallyViewedSession } from '@/sync/stream-lifecycle';
import { useSessionWarmingSync } from '@/sync/session-warming-sync';

const MINI_CHAT_PRESENCE_CHANNEL = 'ohpichamber:mini-chat-presence';

type MiniChatPresenceMessage = {
  type?: string;
  sessionId?: string;
  directory?: string;
  viewed?: boolean;
};

const MiniChatPresenceBridge: React.FC = () => {
  React.useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;

    const channel = new BroadcastChannel(MINI_CHAT_PRESENCE_CHANNEL);
    channel.onmessage = (event) => {
      const data = event.data as MiniChatPresenceMessage | null;
      if (data?.type !== 'mini-chat-session-presence' || !data.sessionId || !data.directory) {
        return;
      }

      const viewed = data.viewed !== false;
      setExternallyViewedSession(data.directory, data.sessionId, viewed);
      if (viewed) {
        markSessionViewed(data.sessionId);
      }
    };

    return () => channel.close();
  }, []);

  return null;
};

const showPartLoadNotice = (title: string, action: { label: string; onClick: () => void }) => {
  toast.info(title, { id: 'part-load-failed', duration: Infinity, action });
};

export function SyncRuntimeEffects({ backgroundWorkEnabled }: {
  backgroundWorkEnabled: boolean;
}) {
  const { locale } = useI18n();
  usePartLoadFailedNotice(locale, showPartLoadNotice);

  useSessionAutoCleanup({ enabled: backgroundWorkEnabled });
  useMergedWorktreeCleanup({ enabled: backgroundWorkEnabled });
  useMessageQueueHoldSync();
  useSessionWarmingSync();
  useSettingsFileSync();

  return null;
}

export function SyncAppEffects({ backgroundWorkEnabled }: {
  backgroundWorkEnabled: boolean;
}) {
  usePwaManifestSync();
  useWindowControlsOverlayLayout();
  useKeyboardShortcuts();

  return (
    <>
      <SyncRuntimeEffects backgroundWorkEnabled={backgroundWorkEnabled} />
      <MiniChatPresenceBridge />
      <FieldDictationHost />
    </>
  );
}
