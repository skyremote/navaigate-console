import type { PluginComposerApi, useRpc, useSdk } from "@get-bb/plugin-sdk/app"
import type { rpcContract } from "../server.ts"
import { MAX_SUMMARY_INPUT, VoiceError, type Caption, type Speech, type ThreadId } from "./shared.ts"

type Composer = Pick<PluginComposerApi, "scope" | "key" | "selection" | "isSubmitting" | "insert" | "focus"
  | "isSubmittingBlocked" | "isEmpty" | "attachmentCount" | "draft" | "replace" | "submit">
type Sender = Pick<ReturnType<typeof useSdk>["threads"], "send">
type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>

function checkTarget(composer: Composer, threadId: ThreadId) {
  if (threadId === null) {
    if (composer.scope.kind !== "new-thread" || composer.selection?.providerId !== "codex") {
      throw new VoiceError("thread")
    }
    return
  }
  if (composer.scope.kind !== "thread" || composer.scope.threadId !== threadId ||
      (composer.selection?.providerId && composer.selection.providerId !== "codex")) {
    throw new VoiceError("thread")
  }
}

export function discussion(lines: Caption[], request: Caption) {
  return lines.filter(line => line.final && line.id !== request.id)
    .map(line => (line.role === "user" ? "Me — " : "Codex — ") + line.text).join("\n\n")
}

export function completedCall(lines: Caption[]) {
  const completed = lines.filter(line => line.final && line.text.trim())
  const turns = completed.map(({ role, text }) => ({ role, text }))
  const text = turns.map(line => (line.role === "user" ? "You — " : "Codex — ") + line.text).join("\n\n")
  return {
    key: completed.map(line => line.id).join(","),
    turns, hasUser: turns.some(turn => turn.role === "user"),
    transcript: text ? "Voice transcript (for context)\n\n" + text : "",
  }
}

export async function makeSummary(rpc: Rpc, threadId: ThreadId, turns: Speech[], signal: AbortSignal) {
  if (signal.aborted || !turns.some(line => line.role === "user")) throw new VoiceError("summary")
  if (JSON.stringify(turns).length > MAX_SUMMARY_INPUT) throw new VoiceError("summaryLong")
  const handle = { threadId, jobId: crypto.randomUUID() }
  const cancel = () => { void rpc.call("summaryCancel", handle).catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    let result = await rpc.call("summaryStart", { ...handle, turns })
    while (!signal.aborted && result.status === "running") {
      result = await rpc.call("summaryRead", handle)
    }
    if (signal.aborted || result.status === "running") throw new VoiceError("summary")
    if (result.status === "failed") throw new VoiceError(result.error)
    if (!result.text.trim()) throw new VoiceError("summary")
    return "Voice call summary (for context)\n\n" + result.text.trim()
  } catch (error) {
    // Also cover a cancellation racing the acknowledgement of summaryStart.
    cancel()
    throw error
  } finally { signal.removeEventListener("abort", cancel) }
}

export function requestText(request: Caption, context = "") {
  const text = request.text.trim()
  if (!text || request.role !== "user" || !request.final) throw new VoiceError("handoff")
  if (!context) return text
  return "Voice conversation for context only\n\n" + context + "\n\nMy request\n\n" + text
}

export function addTextToDraft(composer: Composer, threadId: ThreadId, text: string) {
  checkTarget(composer, threadId)
  if (composer.isSubmitting || !text.trim()) throw new VoiceError("draft")
  if (threadId !== null || composer.draft.text !== text) composer.insert(text, { at: "end", block: true })
  composer.focus()
}

export function addToDraft(composer: Composer, threadId: ThreadId, request: Caption, context = "") {
  addTextToDraft(composer, threadId, requestText(request, context))
}

export async function sendRequest(threads: Sender, composer: Composer, threadId: ThreadId,
  request: Caption, context = "", signal?: AbortSignal) {
  return sendText(threads, composer, threadId, requestText(request, context), signal)
}

export function hasDraft(composer: Composer) {
  const { text, mentions, attachments } = composer.draft
  return !composer.isEmpty || !!(composer.attachmentCount || text.length || mentions.length || attachments.length)
}

// A recap can take longer than a picker change or a complete rewrite of
// the draft. BB's draft and selection snapshots are stable until edited.
export function watchNewThread(composer: Composer) {
  const { key, selection, draft, attachmentCount, scope } = composer
  return () => {
    if (scope.kind !== "new-thread" || composer.scope.kind !== "new-thread" ||
        scope.projectId !== composer.scope.projectId || composer.key !== key ||
        composer.selection !== selection || composer.draft !== draft ||
        composer.attachmentCount !== attachmentCount || composer.isSubmitting) {
      throw new VoiceError("draftChanged")
    }
  }
}

async function submitFirst(composer: Composer, text: string, signal?: AbortSignal) {
  // Use BB's own first-message flow so project, model, permissions and
  // environment all come from the on-screen pickers. Require an empty draft.
  if (composer.isSubmitting || hasDraft(composer)) throw new VoiceError("draftChanged")
  composer.replace(current => {
    if (current.text || current.mentions.length || current.attachments.length) throw new VoiceError("draftChanged")
    return { text, mentions: [] }
  })
  const draft = composer.draft
  const assertCurrent = watchNewThread(composer)
  // The host updates the draft synchronously, but its empty-prompt block
  // clears on the next render. Wait for readiness BEFORE the sole submit.
  const deadline = Date.now() + 1_000
  while (true) {
    checkTarget(composer, null)
    assertCurrent()
    if (signal?.aborted || draft.text !== text || draft.mentions.length || draft.attachments.length ||
        composer.attachmentCount) throw new VoiceError("draftChanged")
    if (Date.now() >= deadline) throw new VoiceError("firstBlocked")
    if (!composer.isSubmittingBlocked) break
    await new Promise(resolve => setTimeout(resolve, 16))
  }
  try { await composer.submit() }
  catch { throw new VoiceError("firstMessage") }
  return "sent" as const
}

export async function sendText(threads: Sender, composer: Composer, threadId: ThreadId, text: string, signal?: AbortSignal) {
  checkTarget(composer, threadId)
  if (!text.trim() || signal?.aborted) throw new VoiceError("handoff")
  if (threadId === null) return submitFirst(composer, text, signal)
  // BB accepts this independently of the editor. Its queued or sent acknowledgement
  // is the only success signal. Never retry a send or touch the existing text or files.
  const result = await threads.send({
    threadId, mode: "steer-if-supported",
    input: [{ type: "text", text, mentions: [] }],
  })
  if (!result?.ok || (result.delivery !== "sent" && result.delivery !== "queued")) {
    throw new VoiceError("handoff")
  }
  return result.delivery
}
