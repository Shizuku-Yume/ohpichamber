import type { SettingsSearchItem } from './search';

export const CHAT_SENDING_SEARCH_ITEMS: readonly SettingsSearchItem[] = [
  {
    id: 'chat.composer',
    page: 'chat',
    titleKey: 'settings.layout.chat.section.sending',
    keywords: ['composer', 'input', 'send', 'paste', 'follow-up'],
  },
  {
    id: 'chat.snippet-picker',
    page: 'chat',
    titleKey: 'settings.page.promptTemplates.title',
    descriptionKey: 'references.picker.preview.comments',
    keywords: ['suggest snippets', 'snippet picker', 'prompt templates', 'autocomplete', 'comments', 'composer', 'slash', '/', '#'],
  },
  {
    id: 'chat.spellcheck',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.enableSpellcheckInTextInputs',
    keywords: ['spelling', 'input'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'chat.large-text-paste',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.largeTextPaste',
    descriptionKey: 'settings.ohpichamber.visual.field.largeTextPasteHint',
    keywords: ['paste', 'clipboard', 'attachment', 'large', 'text', 'file', 'double paste', 'ctrl v', 'cmd v'],
  },
  {
    id: 'chat.document-attach',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.documentAttach',
    descriptionKey: 'settings.ohpichamber.visual.field.documentAttachHint',
    keywords: ['office', 'document', 'word', 'excel', 'powerpoint', 'opendocument', 'docx', 'pptx', 'xlsx', 'odt', 'odp', 'ods', 'drop', 'attachment', 'convert', 'save'],
  },
  {
    id: 'chat.save-pasted-images',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.savePastedImagesAsFiles',
    descriptionKey: 'settings.ohpichamber.visual.field.savePastedImagesAsFilesInfo',
    keywords: ['image', 'screenshot', 'paste', 'vision', 'text-only', 'model', 'path', 'attachment', 'file', 'link'],
  },
  {
    id: 'chat.enter-to-send',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.enterToSend',
    descriptionKey: 'settings.ohpichamber.visual.field.enterToSendHint',
    keywords: ['enter', 'shift enter', 'ctrl enter', 'cmd enter', 'mod enter', 'send', 'newline'],
    isAvailable: (ctx) => !ctx.isMobile,
  },
  {
    id: 'chat.mobile-return-key-sends',
    page: 'chat',
    titleKey: 'settings.ohpichamber.visual.field.mobileReturnKeySends',
    descriptionKey: 'settings.ohpichamber.visual.field.mobileReturnKeySendsHint',
    keywords: ['enter', 'return', 'send', 'newline', 'keyboard', 'enterkeyhint', 'voice', 'dictation', 'swipe up'],
    isAvailable: (ctx) => ctx.isMobile,
  },
];
