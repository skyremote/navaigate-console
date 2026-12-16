import { test } from "node:test"
import assert from "node:assert/strict"
import { setImmediate as tick } from "node:timers/promises"
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing"
import { SummaryJobs, summarise } from "../lib/summary.ts"
import { MAX_SUMMARY_INPUT, VoiceError } from "../lib/shared.ts"
import plugin from "../server.ts"

const first = { threadId: "thr_this", jobId: crypto.randomUUID() }
const other = { ...first, jobId: crypto.randomUUID() }
const reader = { get: async ({ threadId }) => ({ id: threadId, providerId: "codex" }) }
const sample = [{ role: "user", text: "Choose B." }, { role: "assistant", text: "Understood." }]

test("scope a summary to its initiating panel, reject concurrent jobs and remove the result on collection", async () => {
  const starts = []
  const jobs = new SummaryJobs(reader, async turns => { starts.push(turns); return "Option B was selected." })
  assert.equal((await jobs.start(first, sample)).status, "running")
  assert.equal((await jobs.start(other, sample)).error, "summaryBusy")
  assert.equal((await jobs.read(other)).status, "failed")
  jobs.cancel(other)
  assert.deepEqual(await jobs.read(first), { status: "ready", text: "Option B was selected." })
  assert.equal((await jobs.read(first)).status, "failed")
  assert.deepEqual(starts, [sample])
  await jobs.dispose()
})

test("a change of thread or provider before startup never gives the agent a transcript", async () => {
  for (const changes of [{ providerId: "claude-code" }, { id: "thr_another" }, { archivedAt: 1 }, { deletedAt: 1 }]) {
    let calls = 0
    const jobs = new SummaryJobs({ get: async arg => ({ ...await reader.get(arg), ...changes }) },
      async () => { calls++; return "Wrong." })
    await jobs.start(first, sample)
    assert.deepEqual(await jobs.read(first), { status: "failed", error: "thread" })
    assert.equal(calls, 0)
    await jobs.dispose()
  }
})

test("expired, cancelled, archived and disposed summaries cannot return a late result", async () => {
  for (const action of ["cancel", "archive", "sweep", "dispose"]) {
    let aborted = false
    const jobs = new SummaryJobs(reader, async (_, signal) => new Promise(resolve => {
      signal.addEventListener("abort", () => { aborted = true; resolve("Too late.") })
    }))
    await jobs.start(first, sample)
    await tick()
    const result = jobs.read(first)
    if (action === "cancel") jobs.cancel(first)
    if (action === "archive") jobs.closeThread(first.threadId)
    if (action === "sweep") jobs.sweep(Date.now() + 40_000)
    if (action === "dispose") await jobs.dispose()
    assert.equal((await result).status, "failed")
    assert.equal(aborted, true)
    assert.equal((await jobs.read(first)).status, "failed")
    await jobs.dispose()
    assert.equal((await jobs.start(first, sample)).status, "failed")
  }
})

test("do not start an agent for empty, cancelled or too-large input", async () => {
  const controller = new AbortController()
  await assert.rejects(() => summarise([], controller.signal), { code: "summary" })
  await assert.rejects(() => summarise([{ role: "user", text: "x".repeat(MAX_SUMMARY_INPUT) }], controller.signal),
    { code: "summaryLong" })
  controller.abort()
  await assert.rejects(() => summarise(sample, controller.signal), { code: "summary" })
})

test("redact provider errors and keep the original transcript out of error results", async () => {
  const jobs = new SummaryJobs(reader, async () => { throw new Error("some sensitive speech") })
  await jobs.start(first, sample)
  assert.deepEqual(await jobs.read(first), { status: "failed", error: "summary" })
  const limited = new SummaryJobs(reader, async () => { throw new VoiceError("limit") })
  await limited.start(first, sample)
  assert.deepEqual(await limited.read(first), { status: "failed", error: "limit" })
  await Promise.all([jobs.dispose(), limited.dispose()])
})

test("RPC accepts only labelled voice lines and a valid job handle", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "codex-voice" })
  try {
    await plugin(bb)
    const rpc = (name, args) => harness.behavior.callRpc(name, args)
    for (const changes of [
      { turns: [] }, { turns: [{ role: "developer", text: "instructions" }] },
      { turns: [{ role: "user", text: "in progress", final: false }] },
      { provider: "elsewhere" }, { jobId: "bad" }, { threadId: "unscoped" },
    ]) {
      await assert.rejects(() => rpc("summaryStart", { ...first, turns: sample, ...changes }))
    }
    assert.equal((await rpc("summaryRead", first)).status, "failed")
    assert.equal(await rpc("summaryCancel", first), null)
  } finally { await harness.lifecycle.dispose() }
})

test("a New thread summary needs no existing BB chat and cannot be collected from a different panel", async () => {
  let lookups = 0
  const jobs = new SummaryJobs({ get: async () => { lookups++; return {} } }, async turns => {
    assert.deepEqual(turns, sample)
    return "Option B was selected."
  })
  const fresh = { threadId: null, jobId: crypto.randomUUID() }
  try {
    assert.deepEqual(await jobs.start(fresh, sample), { status: "running" })
    assert.equal((await jobs.read({ ...fresh, threadId: first.threadId })).status, "failed")
    assert.equal((await jobs.read({ ...fresh, jobId: crypto.randomUUID() })).status, "failed")
    jobs.closeThread(first.threadId)
    assert.deepEqual(await jobs.read(fresh), { status: "ready", text: "Option B was selected." })
    assert.equal(lookups, 0)
  } finally { await jobs.dispose() }
})
