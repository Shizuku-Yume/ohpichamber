import type { ContextPartMetadata } from "@/lib/messages/contextParts"
import type { FileResourceExpandResult, PromptAttachment, PromptContext, PromptRequest } from "@ohpichamber/agent-contract"
import type { AttachedFile } from "@/stores/types/sessionTypes"
import { runtimeFetch } from "@/lib/runtime-fetch"
import { canonicalClient } from "@/api/canonicalClient"
import { prepareAttachmentsHeldForSend } from "./held-attachments"
import { expandNativeFileResource } from '@/api/fileResourceExpansion'
import { selectAvailableSkillsForDirectory, useSkillsStore } from "@/stores/useSkillsStore"
import { getAllSyncSessions } from "./sync-refs"
import { sendMessage as sendMessageAction } from "./session-send-actions"
import { getRuntimeKey, getRuntimeSwitchRevision } from "@/lib/runtime-switch"

export type CanonicalSkillMentions = {
  names: readonly string[]
}

/**
 * Build the native prompt selection captured at submit time. Session records
 * deliberately do not carry model or agent fields; the PromptRequest does.
 */
export function resolveSendSelection(
  _sessionId: string,
  _directory: string | undefined,
  desired: { providerId: string | null; modelId: string | null; variant?: string; agentId?: string | null; reasoningEffort?: string },
): PromptRequest['options'] {
  if (desired.providerId === null || desired.modelId === null) {
    if (desired.providerId !== desired.modelId) throw new Error("A model selection must include both ids")
    return { providerId: null, modelId: null, agentId: null, variant: null, reasoningEffort: null }
  }
  return {
    providerId: desired.providerId,
    modelId: desired.modelId,
    agentId: desired.agentId ?? null,
    variant: desired.variant ?? null,
    reasoningEffort: desired.reasoningEffort ?? null,
  }
}

type CanonicalSkillScope = {
  sessionId: string
  rootSessionId: string
  workspaceId: string
  projectId: string
}

const resolveCanonicalSkillScope = (sessionId: string): CanonicalSkillScope => {
  const session = getAllSyncSessions().find((candidate) => candidate.sessionId === sessionId)
  if (!session) throw new Error("Cannot expand a skill without an authoritative session record")
  return {
    sessionId: session.sessionId,
    rootSessionId: session.rootSessionId,
    workspaceId: session.workspaceId,
    projectId: session.projectId,
  }
}

export const expandCanonicalSkills = async (
  sessionId: string,
  names: readonly string[],
  argumentsText = "",
  runtimeKey = getRuntimeKey(),
  runtimeRevision = getRuntimeSwitchRevision(),
): Promise<string | null> => {
  const uniqueNames = [...new Set(names)]
  if (uniqueNames.length === 0) return null
  const scope = resolveCanonicalSkillScope(sessionId)
  const catalog = await canonicalClient.getSkillsCatalog(scope)
  assertSendRuntime(runtimeKey, runtimeRevision)
  const byName: Record<string, (typeof catalog.skills)[number]> = Object.fromEntries(
    catalog.skills.map((skill) => [skill.name, skill]),
  )
  const expansions: string[] = []
  for (const name of uniqueNames) {
    const skill = byName[name]
    if (!skill) throw new Error(`Skill "${name}" is unavailable in the active catalog`)
    const result = await canonicalClient.expandSkill(scope, {
      skillId: skill.skillId,
      catalogRevision: catalog.catalogRevision,
      workerGeneration: catalog.worker.workerGeneration,
      arguments: argumentsText,
    })
    assertSendRuntime(runtimeKey, runtimeRevision)
    if (result.message.trim()) expansions.push(result.message)
  }
  return expansions.length > 0 ? expansions.join("\n\n") : null
}

export const assertSendRuntime = (runtimeKey: string, runtimeRevision = getRuntimeSwitchRevision()): void => {
  if (runtimeKey !== getRuntimeKey() || runtimeRevision !== getRuntimeSwitchRevision()) {
    throw new Error("Message was not sent because the runtime changed.")
  }
}

export async function routeMessage(params: {
  runtimeKey?: string
  runtimeRevision?: number
  sessionId: string
  directory?: string | null
  content: string
  providerID: string | null
  modelID: string | null
  settleModelPick?: () => void
  agent?: string
  agentMentionName?: string
  variant?: string
  reasoningEffort?: string
  inputMode?: "normal" | "shell"
  files?: PromptAttachment[]
  additionalParts?: Array<{ text: string; synthetic?: boolean; metadata?: ContextPartMetadata; files?: PromptAttachment[]; systemContext?: 'session-knowledge' }>
  appendSubmissions?: () => void
  delivery?: 'run' | 'steer' | 'follow-up'
  /** Host idempotency key; never a slash command name. */
  commandId?: string
  skills?: CanonicalSkillMentions
  /** Queue capture already ran the native pipeline and preserved the resulting selection. */
  fileResourcesExpanded?: boolean
  /** Goal preparation reuses its authoritative expansion when the prompt is delivered. */
  fileResourceExpansion?: FileResourceExpandResult | null
}): Promise<'command' | 'prompt' | 'shell'> {
  const runtimeKey = params.runtimeKey ?? getRuntimeKey()
  const runtimeRevision = params.runtimeRevision ?? getRuntimeSwitchRevision()
  assertSendRuntime(runtimeKey, runtimeRevision)
  const requestDirectory = params.directory ?? undefined
  const sendSelection = resolveSendSelection(params.sessionId, requestDirectory, {
    providerId: params.providerID,
    modelId: params.modelID,
    variant: params.variant,
    agentId: params.agent,
    reasoningEffort: params.reasoningEffort,
  })

  const additionalContext: PromptContext[] = (params.additionalParts ?? [])
    .filter((part) => part.text.trim().length > 0)
    .map((part) => part.metadata
      ? { kind: 'context', text: part.text, metadata: part.metadata }
      : part.synthetic
        ? { kind: 'synthetic', text: part.text }
        : { kind: 'instruction', text: part.text })
  const skillText = params.skills?.names.length
    ? await expandCanonicalSkills(params.sessionId, params.skills.names, '', runtimeKey, runtimeRevision)
    : null
  const context: PromptContext[] = [
    ...additionalContext,
    ...(skillText ? [{ kind: 'instruction' as const, text: skillText }] : []),
  ]
  const request: PromptRequest = {
    input: {
      text: params.content,
      attachments: [...(params.files ?? []), ...(params.additionalParts ?? []).flatMap((part) => part.files ?? [])],
      context,
      ...(params.agentMentionName ? { agentMention: { agentId: params.agentMentionName } } : {}),
    },
    options: sendSelection,
  }
  const dispatchPrompt = async (): Promise<void> => {
    assertSendRuntime(runtimeKey, runtimeRevision)
    params.appendSubmissions?.()
    await sendMessageAction({
      sessionId: params.sessionId,
      directory: params.directory,
      request,
      mode: params.delivery ?? 'run',
      runtimeKey,
      runtimeRevision,
      commandId: params.commandId,
      optimistic: !params.delivery || params.delivery === 'run',
    })
    assertSendRuntime(runtimeKey, runtimeRevision)
    if (params.providerID && request.options.providerId === params.providerID && request.options.modelId === params.modelID) {
      params.settleModelPick?.()
    }
  }

  if (params.inputMode === "shell") {
    assertSendRuntime(runtimeKey, runtimeRevision)
    await canonicalClient.startShell(params.sessionId, { command: params.content, background: false }, params.commandId)
    assertSendRuntime(runtimeKey, runtimeRevision)
    return 'shell'
  }

  if (!params.fileResourcesExpanded && params.content.startsWith('/')) {
    const expanded = params.fileResourceExpansion === undefined
      ? await expandNativeFileResource(params.content, requestDirectory)
      : params.fileResourceExpansion
    assertSendRuntime(runtimeKey, runtimeRevision)
    if (expanded) {
      request.input.text = expanded.content
      if (expanded.modelSelection) request.options = { ...request.options, ...expanded.modelSelection }
      if (expanded.agentId) request.options = { ...request.options, agentId: expanded.agentId }
      await dispatchPrompt()
      return 'command'
    }
    const invocation = /^\/([^\s]+)(?:\s([\s\S]*))?$/.exec(params.content)
    const matchedSkill = selectAvailableSkillsForDirectory(useSkillsStore.getState(), requestDirectory)
      .find(skill => skill.name === invocation?.[1])
    if (matchedSkill) {
      const expandedSkill = await expandCanonicalSkills(params.sessionId, [matchedSkill.name], invocation?.[2] ?? '', runtimeKey, runtimeRevision)
      if (expandedSkill) request.input.context = [...request.input.context, { kind: 'instruction', text: expandedSkill }]
    }
  }

  await dispatchPrompt()
  return 'prompt'
}

const encodeAttachmentFile = async (file: Blob): Promise<string> => {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ""
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

export const admitPromptAttachments = async (
  attachments: readonly AttachedFile[] | undefined,
  sessionId: string,
  runtimeKey: string,
  runtimeRevision: number,
  directory: string | null,
): Promise<PromptAttachment[] | undefined> => {
  assertSendRuntime(runtimeKey, runtimeRevision)
  if (!attachments?.length) return undefined
  let workspaceId: string | undefined
  const admitted: PromptAttachment[] = []
  const prepared = attachments.some((file) => file.saveOnSend || file.saveCopyOnSend)
    ? await prepareAttachmentsHeldForSend(attachments, directory, () => runtimeKey === getRuntimeKey() && runtimeRevision === getRuntimeSwitchRevision())
    : attachments
  for (const attachment of prepared) {
    assertSendRuntime(runtimeKey, runtimeRevision)
    const uri = attachment.serverPath?.startsWith('attachment://')
      ? attachment.serverPath
      : attachment.dataUrl
    const attachmentId = /^attachment:\/\/([^/?#]+)$/.exec(uri)?.[1]
    if (attachmentId) {
      admitted.push({
        attachmentId,
        name: attachment.filename,
        mediaType: attachment.mimeType,
        size: attachment.size,
        uri,
      })
      continue
    }
    let file: Blob = attachment.file
    if (attachment.source === 'server') {
      const sourcePath = attachment.serverPath ?? attachment.dataUrl
      const path = sourcePath.startsWith('file://')
        ? decodeURIComponent(sourcePath.slice(7)).replace(/^\/([A-Za-z]:\/)/, '$1')
        : sourcePath
      if (!path || /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path)) {
        throw new Error("Server attachment has no native identity or Host file path.")
      }
      // Explicitly attached Host paths use the existing authenticated read
      // policy, including its outside-workspace and OS authorization.
      const response = await runtimeFetch('/api/fs/raw', {
        query: { path, directory: directory ?? undefined, allowOutsideWorkspace: 'true' },
      })
      assertSendRuntime(runtimeKey, runtimeRevision)
      if (!response.ok) throw new Error("Failed to read attachment file bytes")
      file = await response.blob()
      assertSendRuntime(runtimeKey, runtimeRevision)
    }
    if (!workspaceId) {
      workspaceId = getAllSyncSessions().find((session) => session.sessionId === sessionId)?.workspaceId
      if (!workspaceId) {
        const snapshot = await canonicalClient.getSession(sessionId)
        assertSendRuntime(runtimeKey, runtimeRevision)
        workspaceId = snapshot.session.workspaceId
      }
    }
    const data = await encodeAttachmentFile(file)
    assertSendRuntime(runtimeKey, runtimeRevision)
    const uploaded = await canonicalClient.uploadAttachment(
      workspaceId,
      { name: attachment.filename, mediaType: attachment.mimeType, size: file.size },
      data,
    )
    assertSendRuntime(runtimeKey, runtimeRevision)
    admitted.push({
      attachmentId: uploaded.attachmentId,
      name: uploaded.name,
      mediaType: uploaded.mediaType,
      size: uploaded.size,
      uri: uploaded.uri,
    })
  }
  return admitted
}
