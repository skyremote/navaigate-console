import { test } from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { BrowserCall } from "../lib/browser.ts"
import { addToDraft, discussion, sendRequest } from "../lib/handoff.ts"

const threadId = "thr_example"
const line = { id: 1, final: true, role: "user", text: "Summarise the project." }
function composer() {
  return {
    selection: { providerId: "codex" }, scope: { kind: "thread", threadId },
    text: "", sent: [], attachmentCount: 0, isSubmitting: false,
    get isEmpty() { return !this.text && !this.attachmentCount },
    insert(text, { block }) { this.text += block && this.text ? "\n\n" + text : text },
    focus() { this.focused = true },
    async submit() { this.sent.push(this.text); this.text = "" },
  }
}

function sender(delivery = "sent") {
  return { calls: [], async send(payload) { this.calls.push(payload); return { ok: true, delivery } } }
}

test("send the confirmed request straight to the current thread without submitting its composer", async () => {
  const c = composer(), api = sender()
  assert.equal(await sendRequest(api, c, threadId, line), "sent")
  assert.deepEqual(api.calls, [{ threadId, mode: "steer-if-supported",
    input: [{ type: "text", mentions: [], text: line.text }] }])
  assert.deepEqual(c.sent, [])
  for (const bad of [{ ...line, final: false }, { ...line, role: "assistant" }, { ...line, text: "" }]) {
    await assert.rejects(() => sendRequest(api, c, threadId, bad))
  }
  assert.equal(api.calls.length, 1)
})

test("existing drafts, uploads and busy composers remain untouched during direct send", async () => {
  for (const patch of [{ text: "Keep me" }, { attachmentCount: 1 }, { isSubmitting: true }]) {
    const c = Object.assign(composer(), patch), api = sender("queued")
    const previous = c.text
    assert.equal(await sendRequest(api, c, threadId, line), "queued")
    assert.equal(api.calls.length, 1)
    assert.equal(c.sent.length, 0)
    assert.equal(c.text, previous)
    assert.equal(c.attachmentCount, patch.attachmentCount ?? 0)
  }
})

test("switching threads or changing provider prevents sending", async () => {
  for (const patch of [{ selection: { providerId: "claude-code" } }, { scope: { kind: "thread", threadId: "thr_different" } }]) {
    const c = Object.assign(composer(), patch), api = sender()
    await assert.rejects(() => sendRequest(api, c, threadId, line))
    assert.equal(api.calls.length, 0)
  }
})

test("the optional draft uses only selected context, keeps unsent text and excludes partial captions", () => {
  const c = composer()
  c.text = "Keep this draft"
  const context = discussion([line, { id: 2, role: "assistant", text: "I can help.", final: true },
    { id: 3, role: "user", text: "Partial", final: false }], line)
  addToDraft(c, threadId, line, context)
  assert.match(c.text, /^Keep this draft[\s\S]+Voice conversation for context/)
  assert.match(c.text, /Codex — I can help.[\s\S]+My request[\s\S]+Summarise the project./)
  assert.doesNotMatch(c.text, /Partial/)
  assert.deepEqual(c.sent, [])
})

test("do not retry an uncertain delivery or fall back to mutating the draft", async () => {
  const c = composer(), api = sender()
  c.text = "Keep this"
  api.send = async () => { api.calls.push("send"); throw Error("offline") }
  await assert.rejects(() => sendRequest(api, c, threadId, line))
  assert.equal(api.calls.length, 1)
  assert.equal(c.text, "Keep this")
})

function harness(t, opts = {}) {
  const track = { enabled: true, readyState: "live", stop() { this.readyState = "ended" } }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const channel = { close() { this.closed = true } }
  const peers = []
  class Peer {
    constructor() { peers.push(this) }
    addTrack() {}
    createDataChannel(name) { assert.equal(name, "oai-events"); return channel }
    async createOffer() { return { type: "offer", sdp: "test" } }
    async setLocalDescription() {}
    async setRemoteDescription(answer) {
      assert.equal(answer.type, "answer")
      channel.onopen()
    }
    close() { this.closed = true }
  }
  const window = Object.assign(new EventTarget(), { isSecureContext: true, RTCPeerConnection: Peer })
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" })
  const getUserMedia = opts.mic ?? (async () => stream)
  for (const [key, value] of Object.entries({ window, document, navigator: { mediaDevices: { getUserMedia } },
    RTCPeerConnection: Peer })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key])
  }
  const states = [], methods = []
  let resumeRead = () => {}
  const rpc = {
    async call(method, args) {
      methods.push(method)
      if (method === "begin") return opts.begin?.() ?? {}
      if (method === "end") { resumeRead(); return null }
      if (args.revision < 0) return { phase: "ready", revision: 1, captions: [line], sdp: "answer", contextCount: 4 }
      return new Promise(resolve => { resumeRead = () => resolve({ phase: "closed" }) })
    },
  }
  const call = new BrowserCall(rpc, threadId, state => states.push(state))
  t.after(() => call.stop())
  return { call, track, stream, channel, states, methods, peers, window, document }
}

test("no microphone before a click, live mute, immediate release on leaving, no automatic submission", async t => {
  let opened = 0
  const h = harness(t, { mic: async () => { opened++; return h.stream } })
  assert.equal(opened, 0)
  const running = h.call.start()
  await tick()
  assert.equal(opened, 1)
  assert.equal(h.states.at(-1).phase, "live")
  assert.equal(h.states.at(-1).captions[0].text, line.text)
  h.call.mute(true); assert.equal(h.track.enabled, false)
  h.call.mute(false); assert.equal(h.track.enabled, true)
  h.document.visibilityState = "hidden"
  h.document.dispatchEvent(new Event("visibilitychange"))
  await running
  h.call.stop()
  assert.equal(h.track.readyState, "ended")
  assert.equal(h.channel.closed, true)
  assert.equal(h.peers[0].closed, true)
  assert.deepEqual(h.methods, ["begin", "read", "read", "end"])
})

test("permission denial and late permission after cancellation never start a connection", async t => {
  let grant
  const h = harness(t, { mic: () => new Promise(resolve => { grant = resolve }) })
  const running = h.call.start()
  h.call.stop()
  grant(h.stream)
  await running
  assert.equal(h.track.readyState, "ended")
  assert.deepEqual(h.methods, [])
  const states = []
  navigator.mediaDevices.getUserMedia = async () => { throw { name: "NotAllowedError" } }
  await new BrowserCall({}, threadId, state => states.push(state)).start()
  assert.equal(states.at(-1).error, "permission")
})

test("cancel while BB accepts the call cleans up even when the acknowledgement arrives late", async t => {
  let accept
  const h = harness(t, { begin: () => new Promise(resolve => { accept = resolve }) })
  const running = h.call.start()
  await tick()
  h.call.stop()
  assert.equal(h.track.readyState, "ended")
  accept({})
  await running
  assert.deepEqual(h.methods, ["begin", "end"])
})

test("a rejected second call stops its microphone and leaves the existing call alone", async t => {
  const h = harness(t, { begin: () => ({ error: "busy" }) })
  await h.call.start()
  assert.equal(h.states.at(-1).error, "busy")
  assert.equal(h.track.readyState, "ended")
  assert.deepEqual(h.methods, ["begin"])
})

function freshComposer() {
  const c = composer()
  c.scope = { kind: "new-thread", projectId: "proj_test" }
  c.key = "new-test"
  c.isSubmittingBlocked = true
  c.draft = { text: "", mentions: [], attachments: [] }
  c.replace = updater => {
    c.draft = { ...c.draft, ...updater(c.draft) }
    c.text = c.draft.text
  }
  return c
}

test("New thread waits for BB to enable submission and submits the exact request once", async () => {
  const c = freshComposer(), api = sender()
  const pending = sendRequest(api, c, null, line)
  assert.equal(c.draft.text, line.text)
  assert.deepEqual(c.sent, [])
  c.isSubmittingBlocked = false
  assert.equal(await pending, "sent")
  assert.deepEqual(c.sent, [line.text])
  assert.deepEqual(api.calls, [])
})

test("a change or cancellation while BB enables its send button prevents the first submission", async () => {
  for (const change of ["provider", "draft", "file", "other send", "unmount", "picker"]) {
    const c = freshComposer(), api = sender()
    const controller = new AbortController()
    const pending = sendRequest(api, c, null, line, "", controller.signal)
    if (change === "provider") c.selection = { providerId: "claude-code" }
    if (change === "draft") c.replace(() => ({ text: "Other" }))
    if (change === "file") c.attachmentCount++
    if (change === "other send") c.isSubmitting = true
    if (change === "unmount") controller.abort()
    if (change === "picker") c.selection = { ...c.selection, projectId: "other_project" }
    c.isSubmittingBlocked = false
    await assert.rejects(() => pending, { code: change === "provider" ? "thread" : "draftChanged" })
    assert.deepEqual(c.sent, [])
    assert.deepEqual(api.calls, [])
  }
})

test("a failed native creation request is never retried", async () => {
  const c = freshComposer(), api = sender()
  c.isSubmittingBlocked = false
  c.submit = async () => { c.sent.push(c.text); throw new Error("failed") }
  await assert.rejects(() => sendRequest(api, c, null, line), { code: "firstMessage" })
  assert.deepEqual(c.sent, [line.text])
  assert.deepEqual(api.calls, [])
  assert.equal(c.text, line.text)
})
