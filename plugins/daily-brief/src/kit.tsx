// The few shared parts the brief page draws with: the card, the counting figure, the segmented
// control, the meter and the working lattice. They follow NavAIgate Workspace's Home kit so the
// page looks like the rest of the app, but they are this plugin's own copies under their own
// class prefix (nav-db-), so neither plugin can restyle the other. Colours come only from host
// theme tokens.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The one live colour: running work. */
export const LIVE = "var(--attention)";
export const caps = "text-[12px] font-medium text-muted-foreground";
export const tnum: CSSProperties = { fontVariantNumeric: "tabular-nums" };
/** Titles and large figures: the theme's display face where it has one. */
export const display: CSSProperties = { fontFamily: "var(--font-display, var(--font-sans))" };

const EASE = "cubic-bezier(.16,1,.3,1)";
const CSS = `
@keyframes nav-db-rise { from { opacity: 0; transform: translateY(8px) } to { opacity: 1; transform: none } }
@keyframes nav-db-fade { from { opacity: .35 } to { opacity: 1 } }
@keyframes nav-db-grow { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@keyframes nav-db-pop { from { opacity: 0; transform: scale(.5) } to { opacity: 1; transform: none } }
@keyframes nav-db-row { from { opacity: 0; transform: translateY(-4px); filter: blur(2px) } to { opacity: 1; transform: none; filter: none } }
@keyframes nav-db-on { 0%, 100% { opacity: .16; transform: scale(.82); } 14%, 34% { opacity: 1; transform: scale(1); } 52% { opacity: .16; transform: scale(.82); } }
.nav-db-rise { animation: nav-db-rise 420ms ${EASE} both; animation-delay: calc(var(--nav-db-i, 0) * 55ms) }
.nav-db-fade { animation: nav-db-fade 220ms ${EASE} }
.nav-db-grow { transform-origin: left center; animation: nav-db-grow 450ms ${EASE} both }
.nav-db-meter > span { display: block; height: 100% }
.nav-db-meter i { display: block; width: 100%; height: 100%; border-radius: inherit; transform-origin: left center; transition: transform 450ms ${EASE} }
.nav-db-pop { animation: nav-db-pop 380ms ${EASE} both }
.nav-db-row { animation: nav-db-row 240ms ${EASE} both }
.nav-db-seg-ind { transition: transform 200ms ${EASE}, width 200ms ${EASE} }
.nav-db-seg > button { transition: color 200ms ${EASE} }
.nav-db-hover { transition: background-color 150ms ${EASE}, border-color 150ms ${EASE}, opacity 150ms ${EASE} }
.nav-db-lattice > i { animation: nav-db-on var(--nav-db-cycle) ${EASE} infinite }
@keyframes nav-db-slide { from { opacity: 0; transform: translateX(14px) } to { opacity: 1; transform: none } }
@keyframes nav-db-up { from { opacity: 0; transform: translateY(14px) } to { opacity: 1; transform: none } }
@keyframes nav-db-glow { 0% { box-shadow: 0 0 0 0 color-mix(in oklab, var(--attention) 55%, transparent) } 100% { box-shadow: 0 0 0 10px transparent } }
@keyframes nav-db-bar { from { transform: scaleX(0) } to { transform: scaleX(1) } }
.nav-db-slide { animation: nav-db-slide 320ms ${EASE} both }
.nav-db-up { animation: nav-db-up 360ms ${EASE} both }
.nav-db-glow { animation: nav-db-glow 900ms ease-out 2 }
.nav-db-bar { transform-origin: left center; animation: nav-db-bar 600ms ${EASE} both; animation-delay: calc(var(--nav-db-i, 0) * 60ms) }
.nav-db-lift { transition: transform 160ms ${EASE}, border-color 160ms ${EASE}, background-color 160ms ${EASE}, box-shadow 160ms ${EASE} }
.nav-db-lift:hover { transform: translateY(-1px); box-shadow: var(--shadow-sm, 0 2px 8px rgba(0,0,0,.12)) }
.nav-db-lift:active { transform: scale(.985) }
.nav-db-check { transition: background-color 140ms ${EASE}, border-color 140ms ${EASE}, transform 140ms ${EASE} }
.nav-db-check:active { transform: scale(.88) }
.nav-db-pane { scrollbar-width: thin }
@media (prefers-reduced-motion: reduce) {
  .nav-db-rise, .nav-db-fade, .nav-db-grow, .nav-db-pop, .nav-db-row, .nav-db-slide, .nav-db-up, .nav-db-glow, .nav-db-bar { animation: none !important }
  .nav-db-meter i, .nav-db-seg-ind, .nav-db-seg > button, .nav-db-hover, .nav-db-lift, .nav-db-check { transition: none !important }
  .nav-db-lift:hover, .nav-db-lift:active, .nav-db-check:active { transform: none !important }
  .nav-db-lattice > i { animation-duration: 2400ms; animation-delay: 0ms !important; transform: none !important }
}
`;

let injected = false;
export function ensureKitStyle() {
  if (injected || typeof document === "undefined") return;
  // A plugin reload keeps the page and its old style tag, so the text is replaced when it differs.
  const old = document.getElementById("nav-db-style");
  if (old) {
    if (old.textContent !== CSS) old.textContent = CSS;
  } else {
    const el = document.createElement("style");
    el.id = "nav-db-style";
    el.textContent = CSS;
    document.head.appendChild(el);
  }
  injected = true;
}

export const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A card: hairline, 14px radius, label row with an optional control on the right. */
export const cardCls = "rounded-[14px] border border-border bg-card";
/** A tile inside a card: the recessed wash, 10px radius, no border. */
export const tileCls = "rounded-[10px] bg-muted";

export function Card({ label, aside, children, i = 0, className }: { label?: ReactNode; aside?: ReactNode; children: ReactNode; i?: number; className?: string }) {
  ensureKitStyle();
  return (
    <section className={cn(cardCls, "nav-db-rise flex min-w-0 flex-col gap-4 px-4 pb-3 pt-4", className)} style={{ ["--nav-db-i" as string]: i } as CSSProperties}>
      {label || aside ? (
        <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {label ? <div className="min-w-0">{label}</div> : <span />}
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** A whole number that counts up the first time it has a value, then fades in place when it changes. */
export function CountUp({ value, ms = 700 }: { value: number; ms?: number }) {
  ensureKitStyle();
  const [shown, setShown] = useState(() => (reducedMotion() ? value : 0));
  const counted = useRef(false);
  const [fadeKey, setFadeKey] = useState(0);
  useEffect(() => {
    if (counted.current) {
      setShown(value);
      setFadeKey((k) => k + 1);
      return;
    }
    if (value === 0) {
      setShown(0);
      return;
    }
    counted.current = true;
    if (reducedMotion()) {
      setShown(value);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = () => {
      const p = Math.max(0, Math.min(1, (performance.now() - t0) / ms));
      setShown(p >= 1 ? value : Math.round(value * (1 - Math.pow(2, -10 * p))));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return (
    <span className="relative inline-block" style={tnum}>
      <span className="sr-only">{value}</span>
      <span aria-hidden key={fadeKey} className={fadeKey ? "nav-db-fade" : undefined}>{shown}</span>
    </span>
  );
}

/** A segmented control with one sliding indicator. Selection is ink on a raised chip. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: ReadonlyArray<{ value: T; label: ReactNode }>; value: T; onChange: (v: T) => void; label: string }) {
  ensureKitStyle();
  const wrap = useRef<HTMLDivElement>(null);
  const [ind, setInd] = useState<{ x: number; w: number } | null>(null);
  const measure = useCallback(() => {
    const el = wrap.current ? Array.from(wrap.current.querySelectorAll<HTMLButtonElement>("button[data-value]")).find((b) => b.dataset.value === value) : undefined;
    if (!el) return;
    const next = { x: el.offsetLeft, w: el.offsetWidth };
    setInd((prev) => (prev && prev.x === next.x && prev.w === next.w ? prev : next));
  }, [value]);
  useLayoutEffect(measure, [measure, options]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (wrap.current) observer?.observe(wrap.current);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [measure]);
  return (
    <div ref={wrap} role="group" aria-label={label} className="nav-db-seg relative inline-flex max-w-full shrink-0 items-center gap-0.5 overflow-x-auto rounded-[10px] bg-muted p-1">
      {ind ? <span aria-hidden className="nav-db-seg-ind pointer-events-none absolute bottom-1 left-0 top-1 rounded-md bg-card shadow-sm ring-1 ring-border" style={{ width: ind.w, transform: `translateX(${ind.x}px)` }} /> : null}
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            data-value={o.value}
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "relative z-10 inline-flex min-h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on ? "text-foreground" : "text-muted-foreground hover:text-foreground",
              !ind && on ? "bg-card shadow-sm" : null,
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A horizontal meter: track in the wash, fill grows from the left. */
export function Meter({ value, color = "var(--foreground)", label, className }: { value: number; color?: string; label: string; className?: string }) {
  ensureKitStyle();
  const v = Math.max(0, Math.min(1, value));
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} className={cn("nav-db-meter block h-1.5 overflow-hidden rounded-full bg-muted", className)}>
      <span className="nav-db-grow"><i style={{ transform: `scaleX(${v})`, background: color }} /></span>
    </span>
  );
}

/** A 3x3 dot grid whose outer cells light in turn: something is working. Pure CSS; still under reduced motion. */
const ORBIT: Array<number | null> = [0, 1, 2, 7, null, 3, 6, 5, 4];
export function Lattice({ cell = 2.5, gap = 1.5, step = 110 }: { cell?: number; gap?: number; step?: number }) {
  ensureKitStyle();
  return (
    <span aria-hidden className="nav-db-lattice inline-grid shrink-0" style={{ gridTemplateColumns: `repeat(3, ${cell}px)`, gap, ["--nav-db-cycle" as string]: `${step * 8}ms` }}>
      {ORBIT.map((n, i) =>
        n === null ? <b key={i} style={{ width: cell, height: cell }} /> : <i key={i} className="block rounded-full" style={{ width: cell, height: cell, background: LIVE, animationDelay: `${n * step}ms` }} />,
      )}
    </span>
  );
}

/** Runs on an interval, only while the page is shown, and once when it comes back into view. */
export function useVisiblePoll(run: () => void, ms: number): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "hidden") latest.current();
    };
    const id = window.setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [ms]);
}

/** The width of an element, kept current. The page lays itself out by the room it has, not the window's. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0;
      setW((prev) => (Math.abs(prev - next) < 1 ? prev : next));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/**
 * Cards glide to their new place when the list changes (an item ticked, dragged, or moved by a
 * scan) instead of jumping. Mark each card with data-flip="<id>" inside the returned ref.
 */
export function useFlip<T extends HTMLElement>(signature: string): React.RefObject<T | null> {
  const ref = useRef<T>(null);
  const before = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const next = new Map<string, DOMRect>();
    for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-flip]"))) {
      const id = el.dataset.flip ?? "";
      const now = el.getBoundingClientRect();
      next.set(id, now);
      const was = before.current.get(id);
      if (!was || reducedMotion() || typeof el.animate !== "function") continue;
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 340, easing: "cubic-bezier(.16,1,.3,1)" });
    }
    before.current = next;
  }, [signature]);
  return ref;
}
