// bb-plugin-add-mcp frontend: the "Add MCP" page in the left sidebar.
import { useCallback, useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { definePluginApp, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { HistoryItem, rpcContract, Summary } from "./server";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Mode = "form" | "paste";
type Target = "claude" | "codex";

const TEXTAREA =
  "w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-[13px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const PASTE_EXAMPLE = `{
  "mcpServers": {
    "sentry": { "url": "https://mcp.sentry.dev/mcp" }
  }
}

or:  claude mcp add --transport http sentry https://mcp.sentry.dev/mcp`;

const KIND_LABEL: Record<Summary["kind"], string> = {
  http: "web link",
  sse: "web link (SSE)",
  stdio: "program on this Mac",
};

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="mt-4 block">
      <span className="text-sm font-medium">{label}</span>
      {hint ? <span className="ml-2 text-xs text-muted-foreground">{hint}</span> : null}
      <div className="mt-1.5">{children}</div>
    </label>
  );
}

function Tabs({ mode, onChange }: { mode: Mode; onChange: (m: Mode) => void }) {
  const tab = (value: Mode, label: string) => (
    <button
      type="button"
      onClick={() => onChange(value)}
      aria-pressed={mode === value}
      className={cn(
        "min-h-9 flex-1 rounded-md px-3 text-sm transition-colors",
        mode === value ? "bg-card font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
  return (
    <div className="mt-4 flex gap-1 rounded-lg border border-border bg-muted/40 p-1">
      {tab("form", "Link or command")}
      {tab("paste", "Paste a setup")}
    </div>
  );
}

function StepLine({ step }: { step: HistoryItem["steps"][number] }) {
  const who = step.target === "claude" ? "Claude" : "Codex";
  const needsSignIn = step.status !== undefined && /auth/i.test(step.status);
  const icon = step.state === "added" ? "CheckCircle2" : step.state === "skipped" ? "MinusCircle" : "XCircle";
  return (
    <li className="flex items-start gap-2 py-1 text-sm">
      <Icon
        name={icon}
        className={cn(
          "mt-0.5 size-4 shrink-0",
          step.state === "added" && "text-emerald-600 dark:text-emerald-400",
          step.state === "skipped" && "text-muted-foreground",
          step.state === "failed" && "text-destructive",
        )}
      />
      <span className="min-w-0">
        <span className="font-medium">{who}:</span> {step.message}
        {step.status ? <span className="text-muted-foreground"> Status: {step.status}.</span> : null}
        {needsSignIn ? (
          <span className="block text-muted-foreground">
            To sign in, open{" "}
            <a className="underline" href="/plugins/mcp-manager/inventory">
              MCP inventory
            </a>
            , press Refresh, then Re-authenticate on this row.
          </span>
        ) : null}
      </span>
    </li>
  );
}

function ResultCard({ item }: { item: HistoryItem }) {
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{item.entry.name}</span>
        <span className="text-xs text-muted-foreground">
          {KIND_LABEL[item.entry.kind]} · {new Date(item.at).toLocaleString("en-GB")}
        </span>
      </div>
      <ul className="mt-1">
        {item.steps.map((step) => (
          <StepLine key={step.target} step={step} />
        ))}
      </ul>
    </div>
  );
}

function AddMcpPage() {
  const rpc = useRpc<typeof rpcContract>();
  const [mode, setMode] = useState<Mode>("form");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [extra, setExtra] = useState("");
  const [text, setText] = useState("");
  const [targets, setTargets] = useState<Record<Target, boolean>>({ claude: true, codex: true });
  const [preview, setPreview] = useState<{ key: string; entries: Summary[]; error: string | null } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<HistoryItem[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);

  const source =
    mode === "form"
      ? ({ mode, name, target, extra } as const)
      : ({ mode, name, text } as const);
  const empty = mode === "form" ? target.trim() === "" : text.trim() === "";

  const loadHistory = useCallback(() => {
    rpc.call("history", null).then((r) => setHistory(r.items), () => undefined);
  }, [rpc]);
  useEffect(loadHistory, [loadHistory]);
  useRealtime("history-changed", loadHistory);

  // Live check of what will be added, a moment after typing stops.
  const key = JSON.stringify(source);
  useEffect(() => {
    if (empty) {
      setPreview(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      rpc.call("preview", { source }).then(
        (r) => live && setPreview({ ...r, key }),
        () => live && setPreview(null),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, empty, rpc]);

  // Only trust a preview made from exactly what is in the form now.
  const current = preview !== null && preview.key === key ? preview : null;
  const chosen = (Object.keys(targets) as Target[]).filter((t) => targets[t]);
  const ready = !empty && !pending && chosen.length > 0 && current !== null && current.error === null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ready) return;
    setPending(true);
    setError(null);
    try {
      const res = await rpc.call("add", { source, targets: chosen });
      if (res.error) setError(res.error);
      else {
        setLatest(res.results);
        if (res.results.every((r) => r.steps.some((s) => s.state === "added"))) {
          setName("");
          setTarget("");
          setExtra("");
          setText("");
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(false);
    }
  };

  const isUrl = /^https?:\/\//i.test(target.trim());
  const shown = new Set(latest.map((i) => i.at + i.entry.name));
  const older = history.filter((i) => !shown.has(i.at + i.entry.name));

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-2xl px-4 pb-8 pt-3 md:px-5 md:pt-4">
        <p className="text-sm text-muted-foreground">
          Add an MCP once, and every new Claude and Codex chat on this Mac can use it. Chats that are already open
          will not see it until you start a new one.
        </p>

        <form onSubmit={submit}>
          <Tabs mode={mode} onChange={setMode} />

          {mode === "form" ? (
            <>
              <Field label="Name" hint="letters, numbers, - or _">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="sentry" />
              </Field>
              <Field label="Link or command" hint="from the MCP's own instructions">
                <Input
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder="https://mcp.sentry.dev/mcp   or   npx -y @modelcontextprotocol/server-memory"
                />
              </Field>
              <Field
                label={isUrl ? "Headers" : "Keys"}
                hint={isUrl ? "optional, one per line: Name: value" : "optional, one per line: KEY=value"}
              >
                <textarea
                  className={TEXTAREA}
                  rows={2}
                  value={extra}
                  onChange={(e) => setExtra(e.target.value)}
                  placeholder={isUrl ? "Authorization: Bearer abc123" : "API_KEY=abc123"}
                  spellCheck={false}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label="Setup" hint="JSON from the docs, or a claude mcp add line">
                <textarea
                  className={TEXTAREA}
                  rows={8}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={PASTE_EXAMPLE}
                  spellCheck={false}
                />
              </Field>
              <Field label="Name" hint="only if the setup does not give one">
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="sentry" />
              </Field>
            </>
          )}

          {current ? (
            <div
              role="status"
              className={cn(
                "mt-4 rounded-md border px-3 py-2 text-sm",
                current.error ? "border-destructive/40 text-destructive" : "border-border bg-muted/30",
              )}
            >
              {current.error ??
                current.entries.map((e) => (
                  <div key={e.name}>
                    Will add <span className="font-medium">{e.name}</span>: {KIND_LABEL[e.kind]}{" "}
                    {e.kind === "stdio" ? (
                      <>
                        <span className="text-muted-foreground">that runs exactly this:</span>
                        <code className="mt-1 block whitespace-pre-wrap break-all rounded bg-muted px-2 py-1 font-mono text-xs">
                          {e.where}
                        </code>
                      </>
                    ) : (
                      <span className="break-all font-mono text-xs text-muted-foreground">{e.where}</span>
                    )}
                    {e.secretCount > 0 ? (
                      <span className="text-muted-foreground">
                        {" "}
                        ({e.secretCount} {e.secretCount === 1 ? "key" : "keys"}
                        {e.secretKeys && e.secretKeys.length > 0 ? `: ${e.secretKeys.join(", ")}, values hidden` : ""})
                      </span>
                    ) : null}
                  </div>
                ))}
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
            {(["claude", "codex"] as Target[]).map((t) => (
              <label key={t} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0">
                <Checkbox
                  checked={targets[t]}
                  onCheckedChange={(c) => setTargets((prev) => ({ ...prev, [t]: c === true }))}
                />
                {t === "claude" ? "Claude chats" : "Codex chats"}
              </label>
            ))}
            <Button type="submit" className="ml-auto min-h-11 sm:min-h-9" disabled={!ready}>
              <Icon name={pending ? "Loader2" : "Plus"} className={cn("size-4", pending && "animate-spin")} />
              {pending ? "Adding…" : "Add MCP"}
            </Button>
          </div>
        </form>

        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {latest.length > 0 ? (
          <div className="mt-5 space-y-2">
            {latest.map((item) => (
              <ResultCard key={item.at + item.entry.name} item={item} />
            ))}
          </div>
        ) : null}

        {older.length > 0 ? (
          <section className="mt-8">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-medium text-muted-foreground">Added recently</h2>
              <Button
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => rpc.call("clear_history", null).then((r) => setHistory(r.items), () => undefined)}
              >
                Clear
              </Button>
            </div>
            <div className="mt-2 space-y-2">
              {older.slice(0, 10).map((item) => (
                <ResultCard key={item.at + item.entry.name} item={item} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "add-mcp",
    title: "Add MCP",
    icon: "PlugZap",
    path: "add",
    component: AddMcpPage,
  });
});
