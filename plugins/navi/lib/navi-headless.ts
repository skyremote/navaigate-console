// Running one request through Claude Code with no window ("headless"), for
// "Run here" on a meeting. The model gets the meeting text and the request and
// nothing else: no tools, no saved sessions, no settings, hooks or MCP servers,
// and a clean environment. A transcript is other people's words, so nothing in
// it can make the model read a file, run a command or send anything.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export interface HeadlessOptions {
  /** The Claude Code program: a full path, or a name found on the usual paths. */
  binary: string;
  /** A Claude Code profile folder (CLAUDE_CONFIG_DIR) to sign in with; blank uses the default login. */
  configDir: string;
  model: string;
  effort: string;
  system: string;
  /** The meeting and the request, sent on standard input. */
  input: string;
  timeoutMs?: number;
}

export interface HeadlessResult {
  text: string;
  /** The model that answered, as Claude Code reports it. */
  model: string;
  seconds: number;
}

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const USUAL_PATHS = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/**
 * Windows programs need a few system variables to start at all, and PATH uses
 * ";" there. Claude Code's native installer puts claude.exe in ~/.local/bin.
 */
function windowsEnv(paths: string[]): Record<string, string> {
  const keep = ["SystemRoot", "SYSTEMROOT", "windir", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "ComSpec", "PATHEXT"];
  const env: Record<string, string> = {};
  for (const key of keep) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  const own = paths.filter((p) => !p.startsWith("/"));
  env.PATH = [...own, process.env.PATH ?? process.env.Path ?? ""].filter(Boolean).join(";");
  return env;
}

function home(path: string): string {
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** One plain line for a failure, with no paths in it. */
function explain(text: string): string {
  if (/not logged in|run \/login|oauth|authenticat/i.test(text)) {
    return "Claude Code is not signed in for this profile. Sign in, or set the profile folder in the Navi plugin settings.";
  }
  if (/usage limit|rate limit|overloaded/i.test(text)) return "Claude is at its limit right now. Try again later.";
  return "Claude Code could not answer this request.";
}

export function runHeadless(options: HeadlessOptions): Promise<HeadlessResult> {
  const binary = home(options.binary.trim() || "claude");
  const configDir = home(options.configDir.trim());
  const started = Date.now();
  return new Promise((resolve, reject) => {
    void (async () => {
      // An empty private folder as the working folder: no project files or instructions to pick up.
      const folder = await mkdtemp(join(tmpdir(), "navi-run-"));
      const done = (finish: () => void) => {
        void rm(folder, { recursive: true, force: true }).finally(finish);
      };
      const paths = [join(homedir(), ".local", "bin"), ...USUAL_PATHS];
      if (isAbsolute(binary)) paths.unshift(dirname(binary));
      const child = spawn(
        binary,
        [
          "-p",
          "--model", options.model,
          "--effort", options.effort,
          "--tools", "",
          "--strict-mcp-config",
          "--setting-sources", "",
          "--no-session-persistence",
          "--disable-slash-commands",
          "--system-prompt", options.system,
          "--output-format", "json",
        ],
        {
          cwd: folder,
          env: {
            HOME: homedir(),
            USER: userInfo().username,
            ...(process.platform === "win32"
              ? windowsEnv(paths)
              : { PATH: paths.join(":") }),
            ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}),
          },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let output = "";
      let errors = "";
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill("SIGKILL");
        done(() => reject(new Error(message)));
      };
      const timer = setTimeout(() => fail("Claude took too long to answer. Try again."), options.timeoutMs ?? 5 * 60_000);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        output += chunk;
        if (Buffer.byteLength(output) > MAX_OUTPUT_BYTES) fail("Claude's answer was too long to show.");
      });
      child.stderr.on("data", (chunk: string) => {
        if (errors.length < 8000) errors += chunk;
      });
      child.once("error", (error: NodeJS.ErrnoException) => {
        fail(
          error.code === "ENOENT"
            ? "Claude Code was not found. Set its full path in the Navi plugin settings."
            : "Claude Code could not be started.",
        );
      });
      child.once("close", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        done(() => {
          let reply: { is_error?: boolean; result?: unknown; modelUsage?: Record<string, unknown> };
          try {
            reply = JSON.parse(output);
          } catch {
            reject(new Error(explain(`${output}\n${errors}`)));
            return;
          }
          const text = typeof reply.result === "string" ? reply.result.trim() : "";
          if (reply.is_error || !text) {
            reject(new Error(explain(`${text}\n${errors}`)));
            return;
          }
          resolve({
            text,
            model: Object.keys(reply.modelUsage ?? {})[0] ?? options.model,
            seconds: Math.max(1, Math.round((Date.now() - started) / 1000)),
          });
        });
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(options.input);
    })().catch(() => reject(new Error("Claude Code could not be started.")));
  });
}
