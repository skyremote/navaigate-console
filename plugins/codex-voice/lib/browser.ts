import type { useRpc } from "@get-bb/plugin-sdk/app"
import type { rpcContract } from "../server.ts"
import { codeOf, VoiceError, type Caption, type Handle, type Problem } from "./shared.ts"

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>
export interface CallState {
  phase: "idle" | "permission" | "connecting" | "live" | "ended"
  muted: boolean
  blocked: boolean
  contextCount: number
  captions: Caption[]
  thinking: boolean
  error?: Problem
}

export const initial: CallState = {
  phase: "idle", muted: false, blocked: false, contextCount: 0, captions: [], thinking: false,
}

// A batch contains all current partials and any newly completed lines.
// The browser owns completed history until this call panel is dismissed.
export function mergeCaptions(previous: Caption[], batch: Caption[]) {
  const completed = previous.filter(line => line.final)
  const known = new Map(completed.map(line => [line.id, line]))
  for (const line of batch) {
    if (!known.has(line.id)) known.set(line.id, line)
  }
  return [...known.values()].sort((a, b) => a.id - b.id)
}

function microphoneProblem(e: unknown) {
  switch ((e as { name?: string })?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return new VoiceError("permission")
    default:
      return new VoiceError("device")
  }
}

export class BrowserCall {
  private rpc: Rpc
  private threadId: Handle["threadId"]
  private update: (state: CallState) => void
  private state = initial
  private handle?: Handle
  private pc?: RTCPeerConnection
  private channel?: RTCDataChannel
  private player?: HTMLAudioElement
  private stream?: MediaStream
  private hasBegun = false
  private ended = false
  private deadline?: ReturnType<typeof setTimeout>
  private dropped?: ReturnType<typeof setTimeout>
  private heartbeat?: ReturnType<typeof setTimeout>

  constructor(rpc: Rpc, threadId: Handle["threadId"], update: (state: CallState) => void) {
    this.rpc = rpc
    this.threadId = threadId
    this.update = update
  }

  private emit(change: Partial<CallState>) {
    if (this.ended) return
    this.state = { ...this.state, ...change }
    this.update(this.state)
  }

  private refreshLease() {
    clearTimeout(this.heartbeat)
    this.heartbeat = setTimeout(() => this.stop("network"), 13_000)
  }

  private leave = () => this.stop()
  private visibility = () => {
    if (document.visibilityState === "hidden") this.stop()
  }
  private offline = () => this.stop("network")

  async start() {
    if (this.ended || this.state.phase !== "idle") return
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia ||
          !window.RTCPeerConnection || !crypto.randomUUID) {
        throw new VoiceError("unsupported")
      }
      window.addEventListener("pagehide", this.leave)
      window.addEventListener("offline", this.offline)
      document.addEventListener("visibilitychange", this.visibility)
      this.emit({ phase: "permission" })
      // Only a user click reaches this method. A late permission grant must not reopen an ended call.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, autoGainControl: true, noiseSuppression: true },
        video: false,
      }).catch(e => { throw microphoneProblem(e) })
      if (this.ended) { stream.getTracks().forEach(track => track.stop()); return }
      this.stream = stream
      const track = stream.getAudioTracks()[0]
      if (!track || track.readyState !== "live") throw new VoiceError("device")
      track.onended = () => this.stop("device")
      this.emit({ phase: "connecting" })
      this.deadline = setTimeout(() => this.stop("timeout"), 43_000)
      const pc = this.pc = new RTCPeerConnection()
      pc.addTrack(track, stream)
      const channel = this.channel = pc.createDataChannel("oai-events")
      channel.onopen = () => {
        clearTimeout(this.deadline)
        this.emit({ phase: "live" })
      }
      channel.onclose = () => this.stop("disconnected")
      channel.onerror = () => this.stop("disconnected")
      pc.onconnectionstatechange = () => {
        clearTimeout(this.dropped)
        if (pc.connectionState === "failed" || pc.connectionState === "closed") this.stop("disconnected")
        if (pc.connectionState === "disconnected") {
          this.dropped = setTimeout(() => this.stop("disconnected"), 6_000)
        }
      }
      pc.ontrack = ({ track }) => {
        if (this.ended || track.kind !== "audio") return
        const audio = this.player ??= new Audio()
        audio.autoplay = true
        audio.setAttribute("playsinline", "")
        audio.srcObject = new MediaStream([track])
        track.onended = () => this.stop("disconnected")
        void this.play()
      }
      const offer = await pc.createOffer()
      if (this.ended) return
      await pc.setLocalDescription(offer)
      if (this.ended) return
      if (!offer.sdp) throw new VoiceError("realtime")
      const handle = this.handle = { threadId: this.threadId, sessionId: crypto.randomUUID() }
      this.refreshLease()
      const result = await this.rpc.call("begin", { ...handle, offer: offer.sdp })
      if (result.error) throw new VoiceError(result.error)
      this.hasBegun = true
      if (this.ended) { this.hangUp(); return }
      let revision = -1
      let answered = false
      while (!this.ended) {
        const next = await this.rpc.call("read", { ...handle, revision, answered })
        if (this.ended) return
        this.refreshLease()
        if (next.phase === "closed") return this.stop(next.error ?? "expired")
        if (next.sdp && !answered) {
          await pc.setRemoteDescription({ type: "answer", sdp: next.sdp })
          answered = true
        }
        if (next.revision !== revision) {
          this.emit({ contextCount: next.contextCount,
            captions: mergeCaptions(this.state.captions, next.captions), thinking: next.thinking })
          revision = next.revision
        }
      }
    } catch (error) {
      this.stop(codeOf(error, "network"))
    }
  }

  async play() {
    if (!this.player || this.ended) return
    try { await this.player.play(); this.emit({ blocked: false }) }
    catch { this.emit({ blocked: true }) }
  }

  mute(muted: boolean) {
    if (!this.stream || this.ended) return
    this.stream.getAudioTracks().forEach(track => { track.enabled = !muted })
    this.emit({ muted })
  }

  private hangUp() {
    if (this.handle) void this.rpc.call("end", this.handle).catch(() => {})
  }

  stop(error?: Problem) {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.deadline)
    clearTimeout(this.dropped)
    clearTimeout(this.heartbeat)
    window.removeEventListener("pagehide", this.leave)
    window.removeEventListener("offline", this.offline)
    document.removeEventListener("visibilitychange", this.visibility)
    this.stream?.getTracks().forEach(track => { track.onended = null; track.stop() })
    if (this.player) { this.player.pause(); this.player.srcObject = null }
    this.channel?.close()
    this.pc?.close()
    if (this.hasBegun) this.hangUp()
    this.update({ ...this.state, phase: "ended", muted: false, blocked: false, error })
  }
}
