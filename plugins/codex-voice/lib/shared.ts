export type Speaker = "user" | "assistant"
export type Speech = { role: Speaker; text: string }
export type Caption = Speech & { id: number; final: boolean }
// null is BB's New thread screen. It has no history or thread to send to yet.
export type ThreadId = string | null
export type Handle = { threadId: ThreadId; sessionId: string }
export type SummaryHandle = { threadId: ThreadId; jobId: string }
export type SummaryResult = { status: "running" } | { status: "ready"; text: string } |
  { status: "failed"; error: Problem }

export const errors = {
  thread: "Select Codex in New thread or open an available Codex chat.",
  busy: "This conversation already has a call. End it on the other device or try again in a moment.",
  codex: "BB could not start the Codex app server on the BB host.",
  account: "Sign in to Codex with ChatGPT on the BB host.",
  isolated: "Codex could not open a read-only voice session.",
  realtime: "Codex could not connect to native voice. Please try again.",
  unavailable: "This Codex version does not support the native voice connection.",
  limit: "Codex reported a voice usage limit. Try again when it resets.",
  context: "The conversation stopped syncing. Start a new call to refresh it.",
  disconnected: "The voice connection ended. You can start another call.",
  expired: "This call has ended.",
  timeout: "The connection took too long. Check your connection and try again.",
  unsupported: "Open BB in a secure browser with microphone and WebRTC support.",
  permission: "Allow microphone access for BB, then try again.",
  device: "BB could not open the microphone. Check the selected input device.",
  playback: "Your browser paused the audio. Tap to hear Codex.",
  network: "BB lost its connection. Start a new call when you are back online.",
  handoff: "BB did not confirm delivery. Your request is still here. Check the chat before retrying.",
  draftChanged: "The draft or thread settings changed. Nothing was sent. Check the message box before continuing.",
  firstBlocked: "BB is waiting for setup. Check the thread settings and press Send in the message box below.",
  firstMessage: "BB did not confirm a new thread. Check your threads and the message box before sending again.",
  summary: "Codex could not finish the summary. Nothing was sent. You can try again or send the transcript.",
  summaryBusy: "A summary is already running for this chat. Try again when it finishes.",
  summaryLong: "This conversation is too long to summarise in one go. The full transcript is still available.",
  summaryDelivery: "BB did not confirm the summary. Check the chat before retrying.",
  transcriptDelivery: "BB did not confirm the transcript. Check the chat before retrying.",
  captionLong: "One turn exceeded the transcription limit. Only earlier completed turns are available.",
  draft: "BB could not update the draft. Your request is still here.",
} as const
export type Problem = keyof typeof errors

export class VoiceError extends Error {
  code: Problem
  constructor(code: Problem) {
    super(errors[code])
    this.code = code
  }
}

export function codeOf(error: unknown, fallback: Problem): Problem {
  return error instanceof VoiceError ? error.code : fallback
}

// A batch limits one RPC response. The browser keeps all completed turns for this call.
export const MAX_LINES = 24
export const MAX_CAPTION = 64_000
export const MAX_SUMMARY_INPUT = 180_000
export const MAX_SUMMARY_OUTPUT = 4_000
export const MAX_OFFER = 32_768
export const MAX_ANSWER = 65_536
export const LEASE_MS = 30_000
