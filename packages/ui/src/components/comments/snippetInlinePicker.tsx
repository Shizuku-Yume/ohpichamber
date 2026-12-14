import { create } from 'zustand';
import { getSafeStorage } from '@/stores/utils/safeStorage';
import { SnippetAutocomplete } from '@/components/chat/SnippetAutocomplete';
import { matchSnippetTrigger } from '@/components/chat/composer/language/triggers';
import type { InlinePicker } from '@/components/inline-picker/useInlinePicker';

const PICKER_KEY = 'ohpichamber.snippetPickerEnabled';

export const useSnippetPickerPreference = create<{
  enabled: boolean;
  setEnabled: (enabled: boolean) => void;
}>((set) => ({
  enabled: getSafeStorage().getItem(PICKER_KEY) !== 'false',
  setEnabled: (enabled) => {
    getSafeStorage().setItem(PICKER_KEY, String(enabled));
    set({ enabled });
  },
}));

export const snippetInlinePicker: InlinePicker = {
  id: 'snippet',
  match: (value, caret) => {
    if (!useSnippetPickerPreference.getState().enabled) return null;
    const query = matchSnippetTrigger(value, caret);
    return query === null ? null : { from: caret - query.length - 1, query };
  },
  width: 420,
  render: ({ ref, query, style, close, write }) => (
    <SnippetAutocomplete ref={ref} searchQuery={query} onSnippetSelect={(_snippet, trigger) => write(`/${trigger} `)} onClose={close} style={style} />
  ),
};
