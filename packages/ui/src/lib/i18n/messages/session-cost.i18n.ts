/** Session cost threshold strings (Settings section, crossing toast), merged into each locale's main dictionary. */
export const sessionCostI18n = {
  en: {
    'settings.ohpichamber.sessionCost.title': 'Session cost',
    'settings.ohpichamber.sessionCost.field.enabled': 'Warn when a session gets expensive',
    'settings.ohpichamber.sessionCost.field.enabledInfo': 'The cost in Work status turns yellow, then red, once a session and its subagents pass these amounts. While a session runs, a notice appears the moment it passes one. The amounts are what OMP reports, which a subscription may not bill.',
    'settings.ohpichamber.sessionCost.field.warnAt': 'Yellow at',
    'settings.ohpichamber.sessionCost.field.warnAtAria': 'Session cost that turns yellow, in US dollars',
    'settings.ohpichamber.sessionCost.field.criticalAt': 'Red at',
    'settings.ohpichamber.sessionCost.field.criticalAtAria': 'Session cost that turns red, in US dollars',
    'settings.ohpichamber.sessionCost.field.orderError': 'Yellow must be lower than red. The last amounts that fit are kept until it is.',
    'chat.toast.sessionCost.title': 'Session cost passed {threshold}',
    'chat.toast.sessionCost.openSession': 'Open session',
  },
  'zh-CN': {
    'settings.ohpichamber.sessionCost.title': '会话费用',
    'settings.ohpichamber.sessionCost.field.enabled': '会话费用过高时提醒',
    'settings.ohpichamber.sessionCost.field.enabledInfo': '当会话及其子智能体的合计费用超过这些金额时，工作状态中的费用会先变黄，再变红。会话运行期间，费用一超过某个金额就会显示提示。金额为 OMP 报告的数值，订阅套餐可能不会按此计费。',
    'settings.ohpichamber.sessionCost.field.warnAt': '变黄金额',
    'settings.ohpichamber.sessionCost.field.warnAtAria': '会话费用变黄的金额（美元）',
    'settings.ohpichamber.sessionCost.field.criticalAt': '变红金额',
    'settings.ohpichamber.sessionCost.field.criticalAtAria': '会话费用变红的金额（美元）',
    'settings.ohpichamber.sessionCost.field.orderError': '黄色必须低于红色。在此之前沿用上一组有效金额。',
    'chat.toast.sessionCost.title': '会话费用已超过 {threshold}',
    'chat.toast.sessionCost.openSession': '打开会话',
  },
};
