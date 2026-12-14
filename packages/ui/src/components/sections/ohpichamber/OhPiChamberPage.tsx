import React from 'react';
import { OhPiChamberVisualSettings } from './OhPiChamberVisualSettings';
import { ChatSettings } from './ChatSettings';
import { SessionRetentionSettings } from './SessionRetentionSettings';
import { SessionCostSettings } from './SessionCostSettings';
import { MergedWorktreeCleanupSettings } from './MergedWorktreeCleanupSettings';
import { SessionWorkSettings } from './SessionWorkSettings';
import { PasskeySettings } from './PasskeySettings';
import { AppLinkSecuritySettings } from './AppLinkSecuritySettings';
import { DefaultsSettings } from './DefaultsSettings';
import { GitSettings } from './GitSettings';
import { NotificationSettings } from './NotificationSettings';
import { VoiceSettings } from './VoiceSettings';
import { TunnelSettings } from './TunnelSettings';
import { EnvironmentVariablesSettings } from './EnvironmentVariablesSettings';
import { DesktopNetworkSettings } from './DesktopNetworkSettings';
import { DesktopAppSettings, DesktopQuickAccessSettings } from './DesktopAppSettings';
import { OhPiChamberToolsSettings } from './OhPiChamberToolsSettings';
import { MobileAppSettings } from './MobileAppSettings';
import { GeneralFilesAndTerminalSettings, GeneralInterfaceSettings, GeneralPowerSettings } from './GeneralWorkspaceSettings';
import { KeyboardShortcutsSettings } from './KeyboardShortcutsSettings';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import { isDesktopLocalOriginActive, isDesktopShell, isWebRuntime } from '@/lib/desktop';
import { isCapacitorApp } from '@/lib/platform';
import { useI18n } from '@/lib/i18n';
import { subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import type { OhPiChamberSection } from './types';

const useRuntimeEndpointEpoch = (): number => {
    const [epoch, setEpoch] = React.useState(0);

    React.useEffect(() => {
        return subscribeRuntimeEndpointChanged(() => setEpoch((current) => current + 1));
    }, []);

    return epoch;
};

interface OhPiChamberPageProps {
    section: OhPiChamberSection;
}

export const OhPiChamberPage: React.FC<OhPiChamberPageProps> = ({ section }) => {
    const { t } = useI18n();
    const runtimeEndpointEpoch = useRuntimeEndpointEpoch();

    const renderSectionContent = () => {
        switch (section) {
            case 'general':
                return <GeneralSectionContent />;
            case 'visual':
                return <VisualSectionContent />;
            case 'chat':
                return <ChatSectionContent />;
            case 'sessions':
                return <SessionsSectionContent runtimeEndpointEpoch={runtimeEndpointEpoch} />;
            case 'shortcuts':
                return <ShortcutsSectionContent />;
            case 'git':
                return <GitSectionContent />;
            case 'notifications':
                return <NotificationSectionContent />;
            case 'voice':
                return <VoiceSectionContent />;
            case 'tunnel':
                return <TunnelSectionContent key={runtimeEndpointEpoch} />;
            default:
                return null;
        }
    };

    const pageTitle = {
        general: t('settings.page.general.title'),
        visual: t('settings.page.appearance.title'),
        chat: t('settings.page.chat.title'),
        sessions: t('settings.page.sessions.title'),
        shortcuts: t('settings.page.shortcuts.title'),
        git: t('settings.page.git.title'),
        notifications: t('settings.page.notifications.title'),
        voice: t('settings.page.voice.title'),
        tunnel: t('settings.page.tunnel.title'),
    }[section];

    const pageDescription = {
        general: t('settings.page.general.description'),
        visual: t('settings.page.appearance.description'),
        chat: t('settings.page.chat.description'),
        sessions: t('settings.page.sessions.description'),
        shortcuts: t('settings.page.shortcuts.description'),
        git: undefined,
        notifications: t('settings.page.notifications.description'),
        voice: t('settings.page.voice.description'),
        tunnel: t('settings.page.tunnel.description'),
    }[section];

    return (
        <SettingsPageLayout
            title={pageTitle}
            description={pageDescription}
            showSaveStatus
        >
            {renderSectionContent()}
        </SettingsPageLayout>
    );
};

const ShortcutsSectionContent: React.FC = () => {
    return <KeyboardShortcutsSettings />;
};

// General, by what people come here for: the desktop app itself, the agent's
// tools, how other devices reach this app, the window, global shortcuts,
// files and the terminal, then trusted links.
// The layout drops the divider above whichever section renders first.
const GeneralSectionContent: React.FC = () => {
    const runtimeEndpointEpoch = useRuntimeEndpointEpoch();
    const isLocalDesktop = isDesktopShell() && isDesktopLocalOriginActive();
    const showPasskeySettings = isWebRuntime() && !isDesktopShell() && !isCapacitorApp();
    return (
        <>
            {isDesktopShell() && <DesktopAppSettings />}
            <MobileAppSettings />
            <OhPiChamberToolsSettings />
            <DesktopNetworkSettings key={`network-${runtimeEndpointEpoch}`} />
            {showPasskeySettings && <PasskeySettings key={`passkeys-${runtimeEndpointEpoch}`} />}
            <GeneralInterfaceSettings />
            <GeneralPowerSettings />
            {isLocalDesktop && <DesktopQuickAccessSettings />}
            {/* Remounts on a runtime switch: the names come from that server. */}
            <EnvironmentVariablesSettings key={runtimeEndpointEpoch} />
            <GeneralFilesAndTerminalSettings />
            <AppLinkSecuritySettings />
        </>
    );
};

const VisualSectionContent: React.FC = () => {
    return <OhPiChamberVisualSettings visibleSettings={[
        'theme',
        'windowControlsPosition',
        'pwaInstallName',
        'pwaOrientation',
        'mobileKeyboardMode',
        'timeFormat',
        'weekStart',
        'fontSize',
        'terminalFontSize',
        'editorFontSize',
        'spacing',
        'scrollbars',
        'inputBarOffset',
        'animatedActivityIndicators',
    ]} />;
};

// Chat section: the transcript, the composer and the assistance around a session,
// split into tabs by ChatSettings.
const ChatSectionContent: React.FC = () => {
    return <ChatSettings />;
};

const SessionsSectionContent: React.FC<{ runtimeEndpointEpoch: number }> = ({ runtimeEndpointEpoch }) => {
    return (
        <>
            <DefaultsSettings key={`defaults-${runtimeEndpointEpoch}`} />
            <SessionWorkSettings />
            <SessionCostSettings />
            <SessionRetentionSettings />
            <MergedWorktreeCleanupSettings />
        </>
    );
};

const GitSectionContent: React.FC = () => {
    return <GitSettings />;
};

const NotificationSectionContent: React.FC = () => {
    return <NotificationSettings />;
};

const VoiceSectionContent: React.FC = () => {
    return <VoiceSettings />;
};

const TunnelSectionContent: React.FC = () => {
    return <TunnelSettings />;
};
