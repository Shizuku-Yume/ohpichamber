/** Where an agent's question shows (the composer's dock or a card in the chat) and the dock's line that points to the card — merged into each locale's main dictionary. */
export const questionsInChatI18n = {
  en: {
    'settings.ohpichamber.visual.field.questionsPlacement': 'Questions',
    'settings.ohpichamber.visual.field.questionsPlacementInfo': 'Where an agent\'s question appears: in a pop-up above the message box, or as a card in the chat after the agent\'s message. Applies to this device.',
    'settings.ohpichamber.visual.option.questionsPlacement.popup.label': 'Pop-up',
    'settings.ohpichamber.visual.option.questionsPlacement.chat.label': 'In the chat',
    'chat.formDock.showInChatAria': 'Show the question in the chat',
  },
  'zh-CN': {
    'settings.ohpichamber.visual.field.questionsPlacement': '问题',
    'settings.ohpichamber.visual.field.questionsPlacementInfo': '智能体的问题显示在哪里：消息框上方的弹出面板，或在智能体消息之后以卡片形式显示在聊天中。仅适用于此设备。',
    'settings.ohpichamber.visual.option.questionsPlacement.popup.label': '弹出面板',
    'settings.ohpichamber.visual.option.questionsPlacement.chat.label': '在聊天中',
    'chat.formDock.showInChatAria': '在聊天中显示问题',
  },
} as const;
