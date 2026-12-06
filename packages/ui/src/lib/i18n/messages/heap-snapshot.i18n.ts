/** OpenCode memory snapshot strings in the diagnostic timeline dialog, merged into each locale's main dictionary. */
export const heapSnapshotI18n = {
  en: {
    'openCodeStatusDialog.heapSnapshot.hint': 'For memory reports. The file can hold API keys, prompts and file contents, so share it privately.',
    'openCodeStatusDialog.heapSnapshot.written': 'Saved to {path}',
    'openCodeStatusDialog.heapSnapshot.reveal': 'Show in folder',
    'openCodeStatusDialog.heapSnapshot.revealFailed': "Couldn't open the folder",
    'openCodeStatusDialog.heapSnapshot.copyPath': 'Copy path',
    'openCodeStatusDialog.heapSnapshot.pathCopied': 'Path copied',
    'openCodeStatusDialog.heapSnapshot.copyFailed': "Couldn't copy the path",
  },
  'zh-CN': {
    'openCodeStatusDialog.heapSnapshot.hint': '用于报告内存问题。文件可能包含 API 密钥、提示词和文件内容，请仅私下分享。',
    'openCodeStatusDialog.heapSnapshot.written': '已保存到 {path}',
    'openCodeStatusDialog.heapSnapshot.reveal': '在文件夹中显示',
    'openCodeStatusDialog.heapSnapshot.revealFailed': '无法打开文件夹',
    'openCodeStatusDialog.heapSnapshot.copyPath': '复制路径',
    'openCodeStatusDialog.heapSnapshot.pathCopied': '路径已复制',
    'openCodeStatusDialog.heapSnapshot.copyFailed': '无法复制路径',
  },
} as const;
