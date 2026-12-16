import test from "node:test"
import assert from "node:assert/strict"
import { MAX_BYTES, MAX_ITEMS, checkThread, readContext, selectContext, visibleText } from "../lib/context.ts"
import { rpcError } from "../lib/stdio.ts"
import { childEnvironment } from "../lib/profile.ts"

const threadId = "thr_example"
const thread = { id: threadId, providerId: "codex", deletedAt: null, archivedAt: null }
const row = (seq, props = {}) => ({
  kind: "conversation", role: "user", text: "Question " + seq,
  id: "row-" + seq, sourceSeqEnd: seq, initiator: "user", senderThreadId: null, threadId, ...props,
})

test("history only includes this thread's conversation, in visible order", () => {
  const rows = [
    row(1), row(2, { kind: "work" }), row(3, { initiator: "system" }),
    row(4, { threadId: "thr_other" }), row(5, { role: "assistant", text: "Reply" }),
    row(6, { initiator: "agent" }), row(7, { senderThreadId: "thr_other" }),
    row(8, { kind: "turn", children: [row(100, { kind: "work" })] }), row(9, { role: "developer" }), row(10),
  ]
  assert.deepEqual(selectContext(rows, threadId), [
    { role: "user", text: "Question 1", seq: 1 },
    { role: "assistant", text: "Reply", seq: 5 },
    { role: "user", text: "Question 10", seq: 10 },
  ])
  assert.deepEqual(selectContext(rows, threadId, 5).map(x => x.seq), [10])
})

test("remove obvious credentials, attachments, code, embeds and internal citation blocks", () => {
  const source = [
    "Hello", "API_KEY = secret", "Bearer value", "data:image/png;base64,Zm9v",
    "::inline-vis{source=\"thread-storage\"}", "<oai-mem-citation>", "secret", "</oai-mem-citation>",
    "\x60\x60\x60js", "secret", "\x60\x60\x60", "Goodbye", "\x60\x60\x60", "secret",
  ].join("\n")
  const text = visibleText(source)
  assert.match(text, /Hello/)
  assert.match(text, /Goodbye/)
  assert.doesNotMatch(text, /secret|Bearer|value\n|inline-vis|citation|base64/)
})

test("bound text by byte and item count, retaining newest messages", () => {
  const rows = Array.from({ length: 220 }, (_, n) => row(n + 1, { text: "é水".repeat(4_000) }))
  const history = selectContext(rows, threadId)
  assert.equal(history.at(-1).seq, 220)
  assert.ok(history.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0) <= MAX_BYTES)
  assert.ok(history.every(item => !item.text.includes("\uFFFD")))
  assert.equal(selectContext(rows.map((_, n) => row(n + 1)), threadId).length, MAX_ITEMS)
})

test("reject other providers, other thread ids, archived and deleted threads", () => {
  for (const props of [{ providerId: "claude-code" }, { id: "thr_other" }, { deletedAt: 4 }, { archivedAt: 1 }]) {
    assert.throws(() => checkThread({ ...thread, ...props }, threadId), { code: "thread" })
  }
})

test("honour a BB context boundary and keep tool rows deferred", async () => {
  const result = await readContext({
    get: async () => thread,
    timeline: async options => {
      assert.equal(options.deferContent, true)
      assert.equal(options.includeNestedRows, true)
      return { rows: [row(1), row(2)], maxSeq: 5, contextBoundarySeq: 2 }
    },
  }, threadId)
  assert.deepEqual(result, { items: [{ seq: 2, role: "user", text: "Question 2" }], cursor: 5 })
})

test("include folded progress messages, never nested tools or other threads", () => {
  const rows = [
    row(1), row(6, { kind: "turn", children: [
      row(2, { role: "assistant", text: "The test word is mango." }),
      row(3, { kind: "work", text: "internal output" }),
      row(4, { threadId: "thr_other", text: "a different thread" }),
      row(5, { role: "assistant", text: "It worked." }),
    ] }), row(5, { role: "assistant", text: "It worked." }),
    row(7, { threadId: "thr_other", kind: "turn", children: [row(8)] }),
  ]
  assert.deepEqual(selectContext(rows, threadId).map(i => i.seq), [1, 2, 5])
})

test("app server gets no inherited keys, BB controls or language runtime overrides", () => {
  const defaults = childEnvironment({})
  assert.equal(defaults.CODEX_HOME, undefined)
  assert.equal(defaults.XDG_CONFIG_HOME, undefined)
  assert.equal(childEnvironment({ XDG_CONFIG_HOME: "/test-config" }).XDG_CONFIG_HOME, "/test-config")
  const env = childEnvironment({ OPENAI_API_KEY: "private", PATH: "/bin", BB_THREAD_ID: "thr_test",
    NODE_OPTIONS: "--require=bad", GOOGLE_ACCESS_TOKEN: "private", CODEX_HOME: "/test" })
  assert.equal(env.PATH, "/bin")
  assert.equal(env.CODEX_HOME, "/test")
  assert.equal(env.NODE_OPTIONS, undefined)
  assert.equal(env.BB_THREAD_ID, undefined)
  assert.ok(!JSON.stringify(env).includes("private"))
  assert.equal(rpcError("thread/realtime/start", "429 contains private details").code, "limit")
  assert.doesNotMatch(rpcError("thread/start", "invalid private details").message, /private/)
})

test("do not lose the latest question to a long assistant turn", () => {
  const rows = [row(1), ...Array.from({ length: 60 }, (_, i) => row(i + 2, { role: "assistant" }))]
  const history = selectContext(rows, threadId)
  assert.equal(history.length, MAX_ITEMS)
  assert.equal(history[0].seq, 1)
  assert.equal(history.at(-1).seq, 61)
})

test("read a size-limited older page once and keep the first page's live cursor", async () => {
  const pages = []
  const result = await readContext({
    get: async () => thread,
    timeline: async args => {
      pages.push(args)
      if (args.beforeAnchorId) return {
        maxSeq: 13, rows: [row(1)], timelinePage: { returnedSegmentCount: 1, olderCursor: null },
      }
      return { rows: [row(2, { role: "assistant" })], maxSeq: 10, timelinePage: {
        olderCursor: { anchorId: "r2", anchorSeq: 2 }, returnedSegmentCount: 1,
      } }
    },
  }, threadId)
  assert.equal(result.cursor, 10)
  assert.deepEqual(result.items.map(item => item.seq), [1, 2])
  assert.equal(pages.length, 2)
  assert.equal(pages[1].beforeAnchorSeq, 2)
  assert.equal(pages[1].beforeAnchorId, "r2")
  assert.equal(pages[1].segmentLimit, 23)
})
