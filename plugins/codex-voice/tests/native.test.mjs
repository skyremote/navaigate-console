import { test } from "node:test"
import assert from "node:assert/strict"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { NativeVoice } from "../lib/native.ts"
import { summarise } from "../lib/summary.ts"

// Exercise the real child process and JSON-lines code without touching a real account.
// The fake executable is the only program on PATH while constructing each client.
function fixture(t, { auth = "chatgpt", ephemeral = true, sandbox = "readOnly", summaryMode } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "codex-voice-spec-"))
  const executable = join(dir, "codex")
  const log = join(dir, "requests")
  writeFileSync(executable, "#!" + process.execPath + "\n" + [
    "const fs = require('node:fs'), rl = require('node:readline')",
    "const log = " + JSON.stringify(log),
    "const mode = " + JSON.stringify(summaryMode),
    "const send = msg => console.log(JSON.stringify(msg))",
    "fs.appendFileSync(log, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n')",
    "rl.createInterface({input:process.stdin}).on('line', line => {",
    "  const {id,method,params} = JSON.parse(line)",
    "  fs.appendFileSync(log,line+'\\n')",
    "  if(id==null)return",
    "  const result = {",
    "    'account/read': {account:{type:" + JSON.stringify(auth) + "}},",
    "    'config/read': {config:{mcp_servers:{example:{enabled:true},another:{enabled:true}}}},",
    "    'thread/start': {thread:{id:'temp-id',ephemeral:" + ephemeral + "},modelProvider:'openai',sandbox:{type:" + JSON.stringify(sandbox) + "}},",
    "    'turn/start': {turn:{id:'one-turn'}},",
    "  }[method] || {}",
    "  send({id,result})",
    "  if(method==='turn/start'){",
    "    const threadId='temp-id', turnId='one-turn'",
    "    if(mode==='tool')send({method:'item/started',params:{threadId,turnId,item:{type:'commandExecution'}}})",
    "    const text=mode==='invalid'?'invalid':JSON.stringify({summary:'The colour was blue.'})",
    "    send({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',phase:'final_answer',text}}})",
    "    for(const phase of ['commentary','partial_answer'])send({method:'item/completed',params:{threadId,turnId,item:{type:'agentMessage',phase,text:'ignore me'}}})",
    "    send({method:'item/completed',params:{threadId:'unrelated',turnId,item:{type:'agentMessage',text:'not ours'}}})",
    "    send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:mode==='failed'?'failed':'completed'}}})",
    "  }",
    "  if(method==='thread/realtime/start'){",
    "    for(const threadId of ['not-ours','temp-id']){",
    "      send({method:'thread/realtime/sdp',params:{threadId,sdp:'m=audio '+threadId}})",
    "      send({method:'thread/realtime/transcript/done',params:{threadId,role:'assistant',text:threadId}})",
    "    }",
    "  }",
    "})",
  ].join("\n"))
  chmodSync(executable, 0o700)
  const ready = [], captions = [], errors = []
  const path = process.env.PATH
  let voice, result
  try {
    process.env.PATH = dir
    if (summaryMode) result = summarise(history, new AbortController().signal)
    else voice = new NativeVoice({
      ready: sdp => ready.push(sdp), caption: (...args) => captions.push(args),
      fail: error => errors.push(error.code), thinking() {},
    })
  } finally { process.env.PATH = path }
  t.after(async () => { await voice?.close(); rmSync(dir, { recursive: true, force: true }) })
  return {
    voice, ready, captions, errors, result,
    requests: () => readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line)),
  }
}

const history = [{ role: "user", text: "Remember the colour." }, { role: "assistant", text: "Blue." }]
test("both layers of voice get the same history and can target only the new disposable session", async t => {
  const f = fixture(t)
  await f.voice.start("test-offer", history)
  await f.voice.append({ role: "user", text: "The number is 47" })
  await f.voice.close()
  const [meta, ...requests] = f.requests()
  assert.equal(existsSync(meta.cwd), false)
  assert.ok(meta.args.includes("shell_tool") && meta.args.includes("hooks"))
  const select = method => requests.filter(m => m.method === method).map(m => m.params)
  const start = select("thread/start")[0]
  assert.equal(start.ephemeral, true)
  assert.equal(start.sandbox, "read-only")
  assert.equal(start.modelProvider, "openai")
  assert.deepEqual(start.environments, [])
  assert.deepEqual(start.config.mcp_servers, { example: { enabled: false }, another: { enabled: false } })
  assert.equal(select("thread/resume").length, 0)
  assert.equal(select("turn/start").length, 0)
  for (const { params } of requests) if (params.threadId) assert.equal(params.threadId, "temp-id")
  const rt = select("thread/realtime/start")[0]
  for (const label of ["Send full transcript", "Summarise and send", "Send last request"]) {
    assert.ok(rt.prompt.includes(label))
  }
  assert.deepEqual(rt.transport, { type: "webrtc", sdp: "test-offer" })
  assert.equal(rt.includeStartupContext, false)
  assert.equal(rt.clientManagedHandoffs, false)
  assert.deepEqual(rt.initialItems, history)
  const injected = select("thread/inject_items")
  assert.equal(injected.length, 2)
  assert.deepEqual(injected[0].items.map(i => [i.role, i.content[0].text]), [["user", "Remember the colour."], ["assistant", "Blue."]])
  assert.equal(injected[1].items[0].content[0].text, "The number is 47")
  const append = select("thread/realtime/appendText")[0]
  assert.equal(append.role, "developer")
  assert.match(append.text, /The number is 47/)
  assert.equal(select("thread/realtime/stop").length, 1)
  assert.deepEqual(f.captions, [["assistant", "temp-id", true]])
  assert.deepEqual(f.ready, ["m=audio temp-id"])
  assert.deepEqual(f.errors, [])
})

test("the native summary agent starts its own read-only turn with only the quoted call", async t => {
  const f = fixture(t, { summaryMode: "normal" })
  assert.equal(await f.result, "The colour was blue.")
  const [meta, ...requests] = f.requests()
  assert.equal(existsSync(meta.cwd), false)
  const start = requests.find(message => message.method === "thread/start").params
  assert.equal(start.ephemeral, true)
  assert.equal(start.sandbox, "read-only")
  assert.deepEqual(start.environments, [])
  assert.deepEqual(start.config.mcp_servers, { example: { enabled: false }, another: { enabled: false } })
  const turns = requests.filter(message => message.method === "turn/start")
  assert.equal(turns.length, 1)
  const params = turns[0].params
  assert.equal(params.threadId, "temp-id")
  assert.deepEqual(params.environments, [])
  assert.deepEqual(JSON.parse(params.input[0].text.split("\n").at(-1)), history)
  assert.deepEqual(params.outputSchema.required, ["summary"])
  assert.ok(!requests.some(r => /realtime|inject_items|resume/.test(r.method)))
})

test("summary rejects invalid final output, failed turns, tool use and incompatible accounts", async t => {
  for (const [summaryMode, code] of [
    ["invalid", "summary"], ["failed", "summary"], ["tool", "isolated"], ["apiKey", "account"],
  ]) {
    const f = fixture(t, { summaryMode, auth: summaryMode === "apiKey" ? "apiKey" : "chatgpt" })
    await assert.rejects(() => f.result, { code })
    const [meta, ...requests] = f.requests()
    assert.equal(existsSync(meta.cwd), false)
    if (code === "account") assert.ok(!requests.some(r => r.method === "turn/start"))
  }
})

test("reject API-key sign-in and non-isolated sessions before sharing any context", async t => {
  for (const options of [{ auth: "apiKey" }, { ephemeral: false }, { sandbox: "workspaceWrite" }]) {
    const f = fixture(t, options)
    await assert.rejects(() => f.voice.start("offer", history), { code: options.auth ? "account" : "isolated" })
    await f.voice.close()
    assert.equal(f.requests().some(m => ["thread/inject_items", "thread/realtime/start"].includes(m.method)), false)
  }
})

test("a voice call before the first message has an accurate prompt and no injected history", async t => {
  const f = fixture(t)
  await f.voice.start("test-offer", [], true)
  await f.voice.close()
  const messages = f.requests().slice(1)
  const rt = messages.find(message => message.method === "thread/realtime/start").params
  assert.deepEqual(rt.initialItems, [])
  assert.equal(rt.includeStartupContext, false)
  assert.ok(!messages.some(r => r.method === "thread/inject_items"))
  assert.match(rt.prompt, /New thread/)
  assert.match(rt.prompt, /Sending starts a new Codex thread/)
})
