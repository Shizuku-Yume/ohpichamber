import React from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { formatShortcutForDisplay } from '@/lib/shortcuts';
import type { TerminalModifier, TerminalQuickKey } from '@/lib/terminalInput';

type TerminalQuickKeysProps = {
  isTouchTerminal: boolean;
  disabled: boolean;
  activeModifier: TerminalModifier | null;
  onToggle: (modifier: TerminalModifier) => void;
  onPress: (key: TerminalQuickKey) => void;
};

export const TerminalQuickKeys: React.FC<TerminalQuickKeysProps> = ({
  isTouchTerminal, disabled, activeModifier, onToggle, onPress,
}) => {
  const { t } = useI18n();
  const keyProps = {
    size: isTouchTerminal ? 'lg' : 'xs',
    disabled,
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (isTouchTerminal) event.preventDefault();
    },
  } as const;

  // These are physical keys: the arrows keep their direction in every locale.
  return (
    <div className={isTouchTerminal
      ? 'oc-terminal-quick-keys shrink-0 overflow-x-auto border-t border-border/40 bg-[var(--surface-background)] px-2 pt-1.5 pb-[max(0.375rem,calc(var(--oc-app-bottom-safe,0px)-var(--oc-keyboard-inset,0px)))] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
      : 'app-region-no-drag shrink-0 bg-[var(--surface-background)] pb-1 ps-4 pe-2.5 pt-1 text-xs'}
    >
      <div dir="ltr" className={isTouchTerminal ? 'flex min-w-max items-center gap-1.5' : 'flex flex-wrap items-center gap-1'}>
        <Button {...keyProps} variant="outline" onClick={() => onPress('esc')}>
          {t('terminalView.quickKeys.escape')}
        </Button>
        <Button {...keyProps} variant="outline" className="min-w-9" onClick={() => onPress('tab')}>
          <Icon name="arrow-right" />
          <span className="sr-only">{t('terminalView.quickKeys.tabAria')}</span>
        </Button>
        <Button {...keyProps} variant="chip" aria-pressed={activeModifier === 'ctrl'} onClick={() => onToggle('ctrl')}>
          <span className="text-xs font-medium">{formatShortcutForDisplay('ctrl')}</span>
          <span className="sr-only">{t('terminalView.quickKeys.controlModifierAria')}</span>
        </Button>
        <Button {...keyProps} variant="chip" aria-pressed={activeModifier === 'alt'} onClick={() => onToggle('alt')}>
          <span className="text-xs font-medium">{formatShortcutForDisplay('alt')}</span>
          <span className="sr-only">{t('terminalView.quickKeys.altModifierAria')}</span>
        </Button>
        <Button {...keyProps} variant="outline" className="min-w-9" onClick={() => onPress('arrow-up')}>
          <Icon name="arrow-up" />
          <span className="sr-only">{t('terminalView.quickKeys.arrowUpAria')}</span>
        </Button>
        <Button {...keyProps} variant="outline" className="min-w-9" onClick={() => onPress('arrow-left')}>
          <Icon name="arrow-left" />
          <span className="sr-only">{t('terminalView.quickKeys.arrowLeftAria')}</span>
        </Button>
        <Button {...keyProps} variant="outline" className="min-w-9" onClick={() => onPress('arrow-down')}>
          <Icon name="arrow-down" />
          <span className="sr-only">{t('terminalView.quickKeys.arrowDownAria')}</span>
        </Button>
        <Button {...keyProps} variant="outline" className="min-w-9" onClick={() => onPress('arrow-right')}>
          <Icon name="arrow-right" />
          <span className="sr-only">{t('terminalView.quickKeys.arrowRightAria')}</span>
        </Button>
        <Button {...keyProps} variant="outline" className="min-w-9" onClick={() => onPress('enter')}>
          <Icon name="arrow-go-back" />
          <span className="sr-only">{t('terminalView.quickKeys.enterAria')}</span>
        </Button>
      </div>
    </div>
  );
};
