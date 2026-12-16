import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { VoiceError } from "./shared.ts"
import { childEnvironment } from "./profile.ts"

type Pending = { method: string; resolve: (value: unknown) => void; reject: (error: VoiceError) => void }
type Notice = (method: string, params: Record<string, unknown>) => void

export function rpcError(method: string, raw: unknown) {
  const message = typeof raw === "string" ? raw : ""
  if (/rate.?limit|quota|usage.?limit|too many requests|\b429\b/i.test(message)) return new VoiceError("limit")
  if (/sign.in|log.in|unauth|api key|authenticat|\b401\b/i.test(message)) return new VoiceError("account")
  if (/method not found|unknown variant|unsupported|not supported|experimental api/i.test(message)) return new VoiceError("unavailable")
  if (method.startsWith("thread/realtime/")) return new VoiceError("realtime")
  return new VoiceError("codex")
}

export class CodexStdio {
  readonly cwd: string
  private child: ChildProcessWithoutNullStreams
  private next = 0
  private pending = new Map<number, Pending>()
  private closing = false
  private ended = false
  private done: Promise<void>
  private stopped?: Promise<void>

  constructor(notice: Notice, onError: (error: VoiceError) => void) {
    this.cwd = mkdtempSync(join(tmpdir(), "bb-codex-voice-"))
    const args = ["app-server", "--listen", "stdio://"]
    for (const feature of ["hooks", "apps", "plugins", "memories", "multi_agent", "shell_tool", "shell_snapshot"]) {
      args.push("--disable", feature)
    }
    try {
      this.child = spawn("codex", args, {
        cwd: this.cwd, env: childEnvironment(process.env), windowsHide: true,
        shell: false, detached: process.platform !== "win32", stdio: "pipe",
      })
    } catch {
      rmSync(this.cwd, { recursive: true, force: true })
      throw new VoiceError("codex")
    }
    const child = this.child
    child.stderr.resume()
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    let reported = false
    const fail = () => {
      if (!this.closing && !reported) {
        reported = true
        onError(new VoiceError("codex"))
      }
    }
    child.on("error", fail)
    child.stdin.on("error", fail)
    lines.on("error", fail)
    lines.on("line", (line) => {
      try {
        const msg = JSON.parse(line)
        if (typeof msg.method === "string") {
          if (msg.id != null) {
            // Voice does not implement tool dispatch, permissions or credential requests.
            this.write({ id: msg.id, error: { code: -32601, message: "No client tools in voice" } })
          } else if (!this.closing) {
            notice(msg.method, msg.params || {})
          }
        } else {
          const pending = this.pending.get(msg.id)
          if (pending) {
            if (msg.error) pending.reject(rpcError(pending.method, msg.error.message))
            else pending.resolve(msg.result)
          }
        }
      } catch {
        fail()
      }
    })
    this.done = new Promise((resolve) => {
      child.once("close", () => {
        this.ended = true
        lines.close()
        for (const pending of this.pending.values()) pending.reject(new VoiceError("codex"))
        try { rmSync(this.cwd, { recursive: true, force: true }) } catch { /* No user files. */ }
        resolve()
        fail()
      })
    })
  }

  private write(message: object) {
    if (this.ended || !this.child.stdin.writable) throw new VoiceError("codex")
    this.child.stdin.write(JSON.stringify(message) + "\n")
  }

  async initialise() {
    await this.call("initialize", {
      clientInfo: { name: "bb_codex_voice", title: "BB Codex Voice", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    })
    this.write({ method: "initialized", params: {} })
  }

  call<T = unknown>(method: string, params: object, timeout = 12_000): Promise<T> {
    if (this.ended || (this.closing && method !== "thread/realtime/stop")) {
      return Promise.reject(new VoiceError("expired"))
    }
    return new Promise<T>((resolve, reject) => {
      const id = ++this.next
      const clear = () => {
        clearTimeout(timer)
        this.pending.delete(id)
      }
      const timer = setTimeout(() => { clear(); reject(new VoiceError("timeout")) }, timeout)
      this.pending.set(id, {
        method,
        resolve: value => { clear(); resolve(value as T) },
        reject: error => { clear(); reject(error) },
      })
      try { this.write({ id, method, params }) } catch (error) { clear(); reject(error) }
    })
  }

  close(threadId?: string) {
    return this.stopped ??= this.finish(threadId)
  }

  private async finish(threadId?: string) {
    this.closing = true
    if (this.ended) return
    if (threadId) await this.call("thread/realtime/stop", { threadId }, 1_200).catch(() => {})
    if (this.ended) return
    this.child.stdin.end()
    const terminate = (signal: NodeJS.Signals) => {
      if (this.ended || !this.child.pid) return
      try {
        if (process.platform === "win32") this.child.kill(signal)
        else process.kill(-this.child.pid, signal)
      } catch { /* Already stopped. */ }
    }
    const soft = setTimeout(() => terminate("SIGTERM"), 1_000)
    const hard = setTimeout(() => terminate("SIGKILL"), 2_500)
    await this.done
    clearTimeout(soft)
    clearTimeout(hard)
  }
}

type ThreadResult = {
  thread: { id: string; ephemeral: boolean }
  modelProvider: string
  sandbox: { type: string }
}

// Voice and the summarising agent use independent, short-lived native threads.
export async function startIsolatedThread(rpc: CodexStdio, directions: string) {
  await rpc.initialise()
  const { account } = await rpc.call<{ account: { type: string } | null }>(
    "account/read", { refreshToken: false })
  if (account?.type !== "chatgpt") throw new VoiceError("account")

  // Empty TOML tables merge with user settings, so explicitly disable each configured server.
  const servers = await rpc.call<{ config: { mcp_servers?: Record<string, unknown> } }>(
    "config/read", { includeLayers: false, cwd: rpc.cwd },
  ).then(({ config }) => Object.keys(config.mcp_servers ?? {}))
  const result = await rpc.call<ThreadResult>("thread/start", {
    cwd: rpc.cwd, modelProvider: "openai", ephemeral: true, sandbox: "read-only",
    environments: [], selectedCapabilityRoots: [], approvalPolicy: "never",
    baseInstructions: directions, developerInstructions: "Never execute tools or inspect files.",
    config: {
      web_search: "disabled", project_doc_max_bytes: 0,
      mcp_servers: Object.fromEntries(servers.map(name => [name, { enabled: false }])),
    },
  })
  if (result.modelProvider !== "openai" || result.thread?.ephemeral !== true ||
      result.sandbox?.type !== "readOnly" || !result.thread.id) {
    throw new VoiceError("isolated")
  }
  return result.thread.id
}

export function toolStarted(item: unknown) {
  const kind = (item as { type?: string } | undefined)?.type
  return !!kind && ["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall",
    "webSearch", "collabAgentToolCall", "imageGeneration"].includes(kind)
}
