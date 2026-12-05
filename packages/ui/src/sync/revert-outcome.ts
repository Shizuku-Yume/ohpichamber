import { toast } from "sonner"
import { formatMessage, useI18nStore } from "@/lib/i18n/store"
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"
import { refetchSessionMessages, revertToMessage } from "./session-lifecycle"

export async function revertAndReportFiles(sessionId: string, messageId: string): Promise<{ filesUnchanged: boolean }> {
  const runtimeKey = getRuntimeKey()
  const runtimeRevision = getRuntimeSwitchRevision()
  await refetchSessionMessages(sessionId)
  if (runtimeKey !== getRuntimeKey() || runtimeRevision !== getRuntimeSwitchRevision()) {
    throw new Error("Message was not sent because the runtime changed.")
  }
  await revertToMessage(sessionId, messageId)
  if (runtimeKey !== getRuntimeKey() || runtimeRevision !== getRuntimeSwitchRevision()) {
    return { filesUnchanged: false }
  }
  toast.warning(formatMessage(useI18nStore.getState().dictionary, "chat.revert.toast.filesUnchanged"))
  return { filesUnchanged: true }
}
