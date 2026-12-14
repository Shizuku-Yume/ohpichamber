import { rankByQuery } from '@/lib/search/fuzzySearch';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { useI18n } from '@/lib/i18n';
import type { GitCommitDraft } from './useGitCommitDraft';

export function GitmojiPickerDialog({ draft }: { draft: GitCommitDraft }) {
 const { t } = useI18n();
 const { isGitmojiPickerOpen, setIsGitmojiPickerOpen, gitmojiEmojis, gitmojiSearch, setGitmojiSearch, handleSelectGitmoji } = draft;
 return (
  <Dialog open={isGitmojiPickerOpen} onOpenChange={setIsGitmojiPickerOpen}>
   <DialogContent className="max-w-md p-0 overflow-hidden">
    <DialogHeader className="px-4 pt-4">
     <DialogTitle>{t('gitView.gitmoji.title')}</DialogTitle>
    </DialogHeader>
    {/* rankByQuery owns filtering/ordering; cmdk must not re-filter. */}
    <Command className="h-[420px]" shouldFilter={false}>
     <CommandInput
      placeholder={t('gitView.gitmoji.searchPlaceholder')}
      value={gitmojiSearch}
      onValueChange={setGitmojiSearch}
     />
     <CommandList>
      <CommandEmpty>{t('gitView.gitmoji.empty')}</CommandEmpty>
      <CommandGroup>
       {rankByQuery(gitmojiEmojis, gitmojiSearch, (entry) => [entry.code, entry.description, entry.emoji]).map((entry) => (
        <CommandItem
         key={entry.code}
         onSelect={() => handleSelectGitmoji(entry.emoji, entry.code)}
        >
         <span className="text-lg">{entry.emoji}</span>
         <span className="typography-ui-label text-foreground">{entry.code}</span>
         <span className="typography-meta text-muted-foreground">{entry.description}</span>
        </CommandItem>
       ))}
      </CommandGroup>
     </CommandList>
    </Command>
   </DialogContent>
  </Dialog>
 );
}
