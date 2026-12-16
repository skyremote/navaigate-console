import type { BbPluginApi } from "@get-bb/plugin-sdk"
import { VoiceError, type Speech } from "./shared.ts"

type Threads = BbPluginApi["sdk"]["threads"]
type Timeline = Awaited<ReturnType<Threads["timeline"]>>
type Page = Extract<Timeline, { rows: unknown[] }>
type Row = Page["rows"][number]
type Thread = Pick<Awaited<ReturnType<Threads["get"]>>, "providerId" | "id" | "archivedAt" | "deletedAt">
export type ContextItem = Speech & { seq: number }

// Leave room for Codex's own instructions within the v3 startup budget.
export const MAX_BYTES = 20_000
export const MAX_ITEMS = 40
const ITEM_BYTES = 5_000

export function checkThread(thread: Thread, expected: string) {
  if (thread.id !== expected || thread.providerId !== "codex" ||
      thread.archivedAt != null || thread.deletedAt != null) {
    throw new VoiceError("thread")
  }
}

function trimToBytes(text: string, limit: number) {
  if (Buffer.byteLength(text) <= limit) return text
  const head = Buffer.from(text).subarray(0, limit - 3).toString("utf8")
  return head.replace(/\uFFFD$/, "").trimEnd() + "…"
}

export function visibleText(source: string) {
  // Avoid reading out BB embeds, model citations, long code listings and obvious credentials.
  return source
    .replace(/<oai-mem-citation>[\s\S]*?(?:<\/oai-mem-citation>|$)/gi, "")
    .replace(/^::[\w-]+\{.*\}\s*$/gm, "")
    .replace(/^\x60{3}[^\n]*\n[\s\S]*?(?:^\x60{3}\s*$|(?![\s\S]))/gm, "[code omitted]")
    .replace(/data:[^\s,]{1,120};base64,[a-z0-9+/=]+/gi, "[attachment]")
    .replace(/^[^\n]*(?:\bBearer\s+\S+|(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]\s*\S+)[^\n]*$/gim, "[private value omitted]")
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9_]{24,})\b/g, "[private value omitted]")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export function selectContext(rows: Row[], threadId: string, since = 0): ContextItem[] {
  const result: ContextItem[] = []
  let remaining = MAX_BYTES
  const seen = new Set<string>()
  // BB folds previous progress messages into a completed turn. Unwrap that
  // single presentation layer, without walking into tools or child threads.
  const visible = rows.flatMap(row =>
    row.kind === "turn" && row.threadId === threadId ? row.children ?? [] : [row])
    .filter(row => row.threadId === threadId && row.sourceSeqEnd > since && row.kind === "conversation" &&
      (row.role === "assistant" || (row.role === "user" && row.initiator === "user" && row.senderThreadId == null)))
    .reverse()
  // A single, long-running BB turn can have dozens of progress messages.
  // Keep the latest request and, where small, its recent clarifications.
  const questions = visible.filter(row => row.kind === "conversation" &&
    row.role === "user" && row.text.trim()).slice(0, 4)
  let reserved = 0
  for (const question of questions) {
    if (question.kind !== "conversation") continue
    const bytes = Math.min(ITEM_BYTES, Buffer.byteLength(question.text))
    if (reserved + bytes > MAX_BYTES / 3) break
    reserved += bytes
    visible.unshift(question)
  }
  for (const row of visible) {
    if (result.length >= MAX_ITEMS) break
    if (row.kind !== "conversation" || seen.has(row.id)) continue
    const text = trimToBytes(visibleText(row.text), Math.min(ITEM_BYTES, remaining))
    if (!text) continue
    result.push({ text, role: row.role, seq: row.sourceSeqEnd })
    seen.add(row.id)
    remaining -= Buffer.byteLength(text)
    if (remaining < 128) break
  }
  return result.sort((a, b) => a.seq - b.seq)
}

export async function readContext(threads: Threads, threadId: string, since = 0) {
  checkThread(await threads.get({ threadId }), threadId)
  const first = await threads.timeline({
    threadId, segmentLimit: since ? 4 : 24, includeNestedRows: !since, deferContent: true,
  })
  const boundary = Math.max(since, (first.contextBoundarySeq ?? 0) - 1)
  let rows = first.rows
  let items = selectContext(rows, threadId, boundary)
  let cursor = first.timelinePage?.olderCursor
  let remaining = 24 - (first.timelinePage?.returnedSegmentCount ?? 24)
  // BB can cap a response by size before it reaches the requested segment count.
  for (let n = 0; !since && cursor && cursor.anchorSeq > boundary && remaining > 0 && n < 3; n++) {
    if (items.some(item => item.role === "user") &&
        (items.length >= MAX_ITEMS || items.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0) >= MAX_BYTES - 128)) break
    const older = await threads.timeline({
      threadId, beforeAnchorId: cursor.anchorId, beforeAnchorSeq: cursor.anchorSeq,
      segmentLimit: remaining, includeNestedRows: true, deferContent: true,
    })
    rows = [...older.rows, ...rows]
    items = selectContext(rows, threadId, boundary)
    remaining -= older.timelinePage.returnedSegmentCount
    cursor = older.timelinePage.olderCursor
  }
  return { items, cursor: first.maxSeq }
}

export function asSpeech(items: ContextItem[]): Speech[] {
  return items.map(({ role, text }) => ({ role, text }))
}
