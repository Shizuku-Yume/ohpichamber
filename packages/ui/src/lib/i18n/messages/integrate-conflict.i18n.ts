/** An integration conflict kept on the server and acted on from several windows. Merged into each locale's main dictionary. */
export const integrateConflictI18n = {
  en: {
    'gitView.integrate.conflict.changed': 'This integration moved on in another window. This is its current state.',
    'gitView.integrate.conflict.alreadyOpen': 'An integration of these branches is already open. Continue or abort it first.',
    'gitView.integrate.conflict.gone': 'This integration was already finished or aborted in another window.',
    'gitView.integrate.conflict.busy': 'Another window is integrating commits in this repository. Try again when it finishes.',
    'gitView.integrate.conflict.kept': 'Git couldn\'t remove the temporary checkout. It\'s listed as a worktree now, so you can delete it there.',
    'gitView.integrate.conflict.sessionsHeld': 'The integration is over, but a session in its temporary checkout hasn\'t stopped or moved to the project yet. OhPiChamber keeps trying; Continue tries again now.',
  },
  'zh-CN': {
    'gitView.integrate.conflict.changed': '此集成已在另一个窗口中推进。这是它的当前状态。',
    'gitView.integrate.conflict.alreadyOpen': '这些分支已有一个未完成的集成。请先继续或中止它。',
    'gitView.integrate.conflict.gone': '此集成已在另一个窗口中完成或中止。',
    'gitView.integrate.conflict.busy': '另一个窗口正在此仓库中集成提交。请等它完成后重试。',
    'gitView.integrate.conflict.kept': 'Git 无法移除临时检出。它现在显示为工作树，您可以在那里删除它。',
    'gitView.integrate.conflict.sessionsHeld': '集成已结束，但临时检出中的会话尚未停止或移动到项目。OhPiChamber 会继续尝试；点击“继续”可立即重试。',
  },
};
