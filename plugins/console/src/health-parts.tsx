// Health card parts: the rings, the day-strip circles, the measure tiles and their gauges, the chips and the trend chart.
//
// The look, decided once (28 November 2026: "bevels, radius, animation and soft colours"):
//   Type    The theme's display face for figures and titles, its sans for labels. Sizes 11, 12, 13, 15, 18 and the ring figure.
//   Colour  BB theme tokens only. One accent per measure, used at full strength for marks (an arc, a marker) and at
//           7 to 13 per cent as a tint on the surface behind them. White and black appear only as light and shadow.
//   Layout  One column. 8px steps between parts, 4px inside them.
//   Radius  One scale: 24 the card, 14 a surface (panel, tile, ring well), 10 a small control, full for chips and rings.
//   Light   One source, from above: a light top edge and a dark bottom edge on every raised surface, the reverse
//           on a recessed one (the day strip, a gauge, the ring channel).
//   Motion  Only where a value changed or a control was pressed: the ring arc and its figure, a gauge marker, the
//           day highlight, the chart when its measure or range changes, tiles as a group opens. All under 650ms on
//           the house ease, and all off under prefers-reduced-motion, where every end state is already correct.
import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { EASE, prefersReducedMotion } from "./home-kit";
import { smoothPath } from "./health-view";
import { display } from "./shared";

const CSS = `
.nav-hl-surface, .nav-hl-btn { --hl-shade: .55; --hl-edge: .2 }
html:not(.dark) .nav-hl-surface, html:not(.dark) .nav-hl-btn { --hl-shade: .16; --hl-edge: .07 }
.nav-hl-surface { border-radius: 14px; border: 1px solid color-mix(in oklab, var(--tint, var(--border)) 24%, var(--border));
  background: linear-gradient(180deg, rgb(255 255 255 / .045), rgb(255 255 255 / 0) 48%), color-mix(in oklab, var(--tint, var(--card)) 7%, var(--card));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / .07), inset 0 -1px 0 rgb(0 0 0 / var(--hl-edge)), 0 1px 1px rgb(0 0 0 / calc(var(--hl-edge) * .8)), 0 14px 22px -18px rgb(0 0 0 / var(--hl-shade)) }
.nav-hl-on { border-color: color-mix(in oklab, var(--tint) 58%, var(--border));
  background: linear-gradient(180deg, rgb(255 255 255 / .06), rgb(255 255 255 / 0) 48%), color-mix(in oklab, var(--tint) 14%, var(--card)) }
.nav-hl-press { transition: transform 140ms ${EASE}, box-shadow 180ms ${EASE}, border-color 180ms ${EASE}, background-color 180ms ${EASE} }
.nav-hl-press:active { transform: scale(.985) }
@media (hover: hover) {
  .nav-hl-press:hover { transform: translateY(-1px);
    box-shadow: inset 0 1px 0 rgb(255 255 255 / .1), inset 0 -1px 0 rgb(0 0 0 / var(--hl-edge)), 0 2px 3px rgb(0 0 0 / var(--hl-edge)), 0 18px 26px -16px rgb(0 0 0 / calc(var(--hl-shade) * 1.12)) }
  .nav-hl-press:hover:active { transform: scale(.985) }
}
.nav-hl-well { background: color-mix(in oklab, var(--background) 62%, var(--card)); box-shadow: inset 0 1px 2px rgb(0 0 0 / .42), inset 0 -1px 0 rgb(255 255 255 / .045) }
.nav-hl-btn { border: 1px solid var(--border); background: linear-gradient(180deg, rgb(255 255 255 / .05), rgb(255 255 255 / 0)), var(--card);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / .07), 0 1px 2px rgb(0 0 0 / calc(var(--hl-edge) * 1.4));
  transition: transform 140ms ${EASE}, border-color 160ms ${EASE}, opacity 160ms ${EASE} }
.nav-hl-btn:not(:disabled):active { transform: scale(.96) }
@media (hover: hover) { .nav-hl-btn:not(:disabled):hover { border-color: color-mix(in oklab, var(--foreground) 45%, var(--border)) } }
.nav-hl-arc { transition: stroke-dashoffset 620ms ${EASE}, opacity 200ms linear; filter: drop-shadow(0 0 5px color-mix(in oklab, var(--tint) 55%, transparent)) }
.nav-hl-marker { transition: bottom 340ms ${EASE}; background: var(--tint);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--tint) 24%, transparent), 0 1px 2px rgb(0 0 0 / .45), inset 0 1px 0 rgb(255 255 255 / .4) }
.nav-hl-band { transition: bottom 340ms ${EASE}, height 340ms ${EASE}; background: color-mix(in oklab, var(--tint) 38%, transparent) }
.nav-hl-slide { transition: transform 280ms ${EASE} }
.nav-hl-turn { transition: transform 200ms ${EASE} }
.nav-hl-in { animation: nav-hl-in 300ms ${EASE} both; animation-delay: calc(var(--hl-i, 0) * 20ms) }
@keyframes nav-hl-in { from { opacity: 0; transform: translateY(6px) scale(.985) } to { opacity: 1; transform: none } }
.nav-hl-wipe { animation: nav-hl-wipe 480ms ${EASE} both }
@keyframes nav-hl-wipe { from { clip-path: inset(0 100% 0 0) } to { clip-path: inset(0 0 0 0) } }
@media (prefers-reduced-motion: reduce) {
  .nav-hl-press, .nav-hl-btn, .nav-hl-arc, .nav-hl-marker, .nav-hl-band, .nav-hl-slide, .nav-hl-turn { transition: none !important }
  .nav-hl-press:hover, .nav-hl-press:active, .nav-hl-btn:active { transform: none !important }
  .nav-hl-in, .nav-hl-wipe { animation: none !important }
}
`;

let injected = false;
export function ensureHealthStyle() {
  if (injected || typeof document === "undefined") return;
  // A plugin reload keeps the page and its old style tag, so the text is replaced when it differs.
  const old = document.getElementById("nav-hl-style");
  if (old) {
    if (old.textContent !== CSS) old.textContent = CSS;
  } else {
    const el = document.createElement("style");
    el.id = "nav-hl-style";
    el.textContent = CSS;
    document.head.appendChild(el);
  }
  injected = true;
}

const tint = (colour: string): CSSProperties => ({ ["--tint" as string]: colour });
const percent = (value: number | null) => (value === null ? 0 : Math.min(100, Math.max(0, value)));
/** Motion needs a browser that can report the reduced-motion choice. Without one (a test, a server), figures show their end value at once. */
const canAnimate = () => typeof window !== "undefined" && typeof window.matchMedia === "function"
  && typeof requestAnimationFrame === "function" && !prefersReducedMotion();

/** The figure shown while a number moves to a new value. The first value counts from zero, like the arc beside it. */
function useTween(target: number | null, ms = 520): number | null {
  const [shown, setShown] = useState<number | null>(() => (target !== null && canAnimate() ? 0 : target));
  const from = useRef<number>(0);
  useEffect(() => {
    if (target === null || !canAnimate()) {
      from.current = target ?? 0;
      setShown(target);
      return;
    }
    const start = from.current;
    const began = performance.now();
    let frame = 0;
    const step = () => {
      const p = Math.min(1, (performance.now() - began) / ms);
      const value = Math.round(start + (target - start) * (1 - Math.pow(1 - p, 3)));
      from.current = value;
      setShown(value);
      if (p < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, ms]);
  return shown;
}

/**
 * The ring itself: a raised rim, a recessed channel, the arc that fills it, and a raised disc that holds the figure.
 * `figure` is the type size in the 120-unit drawing, so a small ring can carry a relatively larger number.
 */
function Bezel({ value, colour, figure = 30 }: { value: number | null; colour: string; figure?: number }) {
  ensureHealthStyle();
  const id = `nav-hl-b${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const r = 45;
  const c = 2 * Math.PI * r;
  const fill = percent(value);
  const shown = useTween(value);
  // A ring that mounts with its value already known (a switch from Short to Full) would show a full arc beside
  // a figure still counting from zero, because a CSS transition does not run on mount. So the arc starts empty
  // and is released two frames later: the first frame paints it empty, the second lets it sweep with the figure.
  const [drawn, setDrawn] = useState(() => !canAnimate());
  useEffect(() => {
    if (drawn) return;
    let second = 0;
    const first = requestAnimationFrame(() => { second = requestAnimationFrame(() => setDrawn(true)); });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [drawn]);
  const swept = drawn ? fill : 0;
  return (
    <svg viewBox="0 0 120 120" className="block h-auto w-full" aria-hidden="true" style={tint(colour)}>
      <defs>
        <linearGradient id={`${id}rim`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="rgb(255 255 255)" stopOpacity="0.2" />
          <stop offset="1" stopColor="rgb(255 255 255)" stopOpacity="0.02" />
        </linearGradient>
        <linearGradient id={`${id}disc`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" style={{ stopColor: "color-mix(in oklab, var(--foreground) 9%, var(--card))" }} />
          <stop offset="1" style={{ stopColor: "color-mix(in oklab, var(--background) 25%, var(--card))" }} />
        </linearGradient>
        <linearGradient id={`${id}arc`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: `color-mix(in oklab, ${colour} 72%, white)` }} />
          <stop offset="1" style={{ stopColor: colour }} />
        </linearGradient>
      </defs>
      <circle cx="60" cy="60" r="57" style={{ fill: "color-mix(in oklab, var(--foreground) 5%, var(--card))" }} stroke={`url(#${id}rim)`} strokeWidth="1.2" />
      <circle cx="60" cy="60" r={r} fill="none" strokeWidth="14" style={{ stroke: "color-mix(in oklab, var(--background) 68%, var(--card))" }} />
      <circle cx="60" cy="60" r={r} fill="none" strokeWidth="14" style={{ stroke: `color-mix(in oklab, ${colour} 13%, transparent)` }} />
      <circle cx="60" cy="60" r="52" fill="none" strokeWidth="1" stroke="rgb(0 0 0)" strokeOpacity="0.32" />
      <circle cx="60" cy="60" r={r} fill="none" strokeWidth="9" strokeLinecap="round" stroke={`url(#${id}arc)`} className="nav-hl-arc"
        strokeDasharray={c} strokeDashoffset={c * (1 - swept / 100)} transform="rotate(-90 60 60)" opacity={swept > 0 ? 1 : 0} />
      <circle cx="60" cy="60" r="37.5" fill={`url(#${id}disc)`} stroke="rgb(255 255 255)" strokeOpacity="0.07" strokeWidth="1" />
      <text x="60" y="61" textAnchor="middle" dominantBaseline="central" className="fill-foreground tabular-nums"
        style={{ ...display, fontSize: figure, fontWeight: 600, letterSpacing: "-0.02em" }}>{shown ?? "–"}</text>
    </svg>
  );
}

/** One of the three large rings. It is also the button that shows that figure's trend. */
/** A ring with its plain name. With `onSelect` it is a button that shows that ring's trend; without, a plain figure (Food). */
export function Ring({ value, label, note, colour, selected = false, onSelect, action }: {
  value: number | null; label: string; note?: string; colour: string; selected?: boolean; onSelect?: () => void;
  /** What pressing it does, read out after the figure. Without it: "Show the <label> trend." */
  action?: string;
}) {
  ensureHealthStyle();
  const inside = (
    <>
      <span className="block w-full max-w-[132px]"><Bezel value={value} colour={colour} /></span>
      <span className="mt-2 text-[15px] font-medium leading-tight" style={display}>{label}</span>
      {note ? <span className="mt-0.5 text-center text-xs leading-tight text-muted-foreground">{note}</span> : null}
    </>
  );
  const reading = `${label}: ${value === null ? "no reading" : `${value} out of 100`}`;
  if (!onSelect) {
    return (
      <div data-nav-part="health-ring" role="img" aria-label={reading} style={tint(colour)}
        className="nav-hl-surface flex min-w-0 flex-col items-center px-1 pb-3 pt-3.5">{inside}</div>
    );
  }
  return (
    <button type="button" data-nav-part="health-ring" aria-pressed={selected} onClick={onSelect} style={tint(colour)}
      aria-label={`${reading}. ${action ?? `Show the ${label} trend.`}`}
      className={cn("nav-hl-surface nav-hl-press flex min-w-0 flex-col items-center px-1 pb-3 pt-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring", selected ? "nav-hl-on" : null)}>
      {inside}
    </button>
  );
}

/** A ring for the short view: the same drawing at a third of the size, beside its name, the usual score and the last week. */
export function RingSummary({ value, label, usual, week, colour }: {
  value: number | null; label: string; usual: number | null; week: Array<number | null>; colour: string;
}) {
  ensureHealthStyle();
  return (
    <div data-nav-part="health-short-ring" role="group" style={tint(colour)}
      aria-label={`${label}: ${value === null ? "no reading" : `${value} out of 100`}${usual === null ? "" : `, usual ${usual}`}`}
      className="nav-hl-surface flex min-w-0 flex-col items-center gap-1.5 px-2 py-2.5 text-center sm:flex-row sm:gap-3 sm:px-3 sm:text-left">
      <span className="block w-[58px] shrink-0"><Bezel value={value} colour={colour} figure={36} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium leading-tight" style={display}>{label}</span>
        <span className="block text-xs leading-tight text-muted-foreground">{usual === null ? "No usual yet" : `usual ${usual}`}</span>
        <Spark values={week} colour={colour} />
      </span>
    </div>
  );
}

/** The last few days as a small line, with the newest day as the larger dot. A day with no score breaks the line. */
export function Spark({ values, colour }: { values: Array<number | null>; colour: string }) {
  const W = 96;
  const H = 24;
  const step = values.length > 1 ? (W - 8) / (values.length - 1) : 0;
  const at = (value: number, i: number): [number, number] => [4 + i * step, H - 4 - (percent(value) / 100) * (H - 8)];
  const parts: Array<Array<[number, number]>> = [[]];
  values.forEach((value, i) => {
    if (value === null) parts.push([]);
    else parts.at(-1)!.push(at(value, i));
  });
  const dots = parts.flat();
  const last = values.at(-1) ?? null;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto mt-1 block h-6 w-full max-w-[96px] sm:mx-0" aria-hidden="true">
      {parts.filter((part) => part.length > 1).map((part, i) => (
        <path key={i} d={smoothPath(part)} fill="none" stroke={colour} strokeOpacity="0.7" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {dots.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={last !== null && i === dots.length - 1 ? 3 : 1.5} fill={colour} />)}
    </svg>
  );
}

/** The small circle under each date on the day strip. */
export function MiniRing({ value, colour }: { value: number | null; colour: string }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  const fill = percent(value);
  return (
    <svg viewBox="0 0 20 20" className="size-[18px]" aria-hidden="true">
      <circle cx="10" cy="10" r={r} fill="none" strokeWidth="3" style={{ stroke: `color-mix(in oklab, ${colour} 22%, var(--muted))` }} />
      {fill > 0 ? <circle cx="10" cy="10" r={r} fill="none" strokeWidth="3" strokeLinecap="round" stroke={colour}
        strokeDasharray={c} strokeDashoffset={c * (1 - fill / 100)} transform="rotate(-90 10 10)" /> : null}
    </svg>
  );
}

/**
 * The gauge at the side of a tile: a recessed capsule, a band for the middle half of the last 30 days,
 * and a marker for this day. `marker` and `band` are shares (0 to 1) of the low-to-high range.
 */
function Gauge({ marker, band }: { marker: number | null; band: { from: number; to: number } | null }) {
  return (
    <span aria-hidden className="nav-hl-well relative my-0.5 block w-2.5 shrink-0 self-stretch rounded-full">
      {band ? <span className="nav-hl-band absolute inset-x-0.5 block rounded-full" style={{ bottom: `${band.from * 100}%`, height: `${Math.max(6, (band.to - band.from) * 100)}%` }} /> : null}
      {marker !== null ? <span className="nav-hl-marker absolute left-1/2 block size-3 -translate-x-1/2 rounded-full" style={{ bottom: `calc(${marker} * (100% - 12px))` }} /> : null}
    </span>
  );
}

/** One measure for the chosen day: its figure, where it stands against the last 30 days, and the gauge that shows it. */
export function Tile({ title, name, value, standing, detail, colour, marker, band, selected, onSelect, index = 0 }: {
  /** The full name, read out and shown on hover. `name` is the short one on the tile, so every figure sits on the same line. */
  title: string; name?: string; value: string | null;
  /** The visible line under the figure: "Usual range", "30-day low", "So far today", or a source and date. */
  standing: ReactNode;
  /** Read out with the figure but not shown: the 30-day average. */
  detail: string | null;
  colour: string; marker: number | null; band: { from: number; to: number } | null; selected: boolean; onSelect: () => void; index?: number;
}) {
  ensureHealthStyle();
  return (
    <button type="button" data-nav-part="health-tile" aria-pressed={selected} onClick={onSelect} title={detail ? `${title} · ${detail}` : title}
      aria-label={`${title}: ${value ?? "no reading"}${detail ? `. ${detail}` : ""}. Show the trend.`}
      style={{ ...tint(colour), ["--hl-i" as string]: index }}
      className={cn("nav-hl-surface nav-hl-press nav-hl-in flex min-h-[88px] min-w-0 items-stretch gap-2.5 py-2.5 pl-3 pr-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", selected ? "nav-hl-on" : null)}>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-xs leading-tight text-muted-foreground">{name ?? title}</span>
        <span className={cn("mt-1 text-lg font-medium leading-6 tracking-tight tabular-nums", value === null ? "text-muted-foreground" : null)} style={display}>
          {value ?? "No reading"}
        </span>
        <span className="mt-auto pt-1 text-xs leading-tight text-muted-foreground">{standing}</span>
      </span>
      <Gauge marker={marker} band={band} />
    </button>
  );
}

/** A reading in one line: the name, the figure, and a low or high tag when the day stands at the end of its range. */
export function Chip({ label, value, flag, soFar, colour }: { label: string; value: string; flag: "low" | "high" | null; soFar: boolean; colour: string }) {
  ensureHealthStyle();
  return (
    <span data-nav-part="health-chip" style={flag ? tint(colour) : undefined}
      className={cn("inline-flex items-baseline gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs leading-5",
        flag ? "nav-hl-on" : "border-border")}>
      <span className="text-muted-foreground">{label}</span>{" "}
      <span className="font-medium tabular-nums text-foreground">{value}</span>
      {flag ? <span className="font-medium text-foreground"> <span aria-hidden style={{ color: colour }}>{flag === "low" ? "↓" : "↑"}</span> {flag}</span> : null}
      {soFar ? <span className="text-[11px] text-muted-foreground"> so far</span> : null}{" "}
    </span>
  );
}

export type TrendPoint = { t: number; value: number; text: string };

/**
 * The trend line, smoothed so it never overshoots a reading. Each reading is a dot when there are few enough
 * to tell apart, and a reading with no neighbour always gets a dot, so it never disappears. Pointing at the
 * chart reads out the nearest day. The line wipes in when the measure or the range changes.
 */
export function TrendChart({ points, domain, min, max, colour, baseline, label, idle, first, last, gap }: {
  points: TrendPoint[]; domain: [number, number]; min: number; max: number; colour: string; baseline: number | null;
  label: string; idle: string; first: string; last: string; gap: number;
}) {
  ensureHealthStyle();
  const W = 600;
  const H = 140;
  const svg = useRef<SVGSVGElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const id = `nav-hl-g${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [t0, t1] = domain;
  const inset = 7; // room for the first and last dot, which would be cut in half at the edge
  const x = (t: number) => (t1 > t0 ? inset + ((t - t0) / (t1 - t0)) * (W - 2 * inset) : W / 2);
  const y = (v: number) => H - 10 - ((Math.min(max, Math.max(min, v)) - min) / Math.max(1e-9, max - min)) * (H - 22);
  const parts: TrendPoint[][] = [];
  for (const point of points) {
    const part = parts.at(-1);
    if (part && point.t - part.at(-1)!.t <= gap) part.push(point);
    else parts.push([point]);
  }
  const joined = parts.filter((part) => part.length > 1);
  const path = (part: TrendPoint[]) => smoothPath(part.map((p): [number, number] => [x(p.t), y(p.value)]));
  const line = joined.map(path).join(" ");
  const area = joined.map((part) => `${path(part)} L${x(part.at(-1)!.t).toFixed(1)},${H} L${x(part[0]!.t).toFixed(1)},${H} Z`).join(" ");
  const dots = points.length <= 31 ? points : parts.filter((part) => part.length === 1).map((part) => part[0]!);
  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = svg.current?.getBoundingClientRect();
    if (!box?.width || !points.length) return;
    const at = ((event.clientX - box.left) / box.width) * W;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(points[i]!.t) - at) < Math.abs(x(points[best]!.t) - at)) best = i;
    setActive(best);
  };
  const shown = active !== null ? points[active] ?? null : null;
  const dot = (p: TrendPoint, width: number, stroke = colour) => (
    <line key={`${p.t}-${width}`} x1={x(p.t)} x2={x(p.t)} y1={y(p.value)} y2={y(p.value)} stroke={stroke} strokeWidth={width} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  );
  return (
    <div data-nav-part="health-trend">
      <svg ref={svg} role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full touch-pan-y" style={{ height: H }}
        onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setActive(null)}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={colour} stopOpacity="0.26" />
            <stop offset="0.7" stopColor={colour} stopOpacity="0.05" />
            <stop offset="1" stopColor={colour} stopOpacity="0" />
          </linearGradient>
        </defs>
        {baseline !== null ? <line x1="0" x2={W} y1={y(baseline)} y2={y(baseline)} stroke="var(--muted-foreground)" strokeOpacity="0.4" strokeDasharray="2 5" vectorEffect="non-scaling-stroke" /> : null}
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        <g className="nav-hl-wipe">
          {area ? <path d={area} fill={`url(#${id})`} /> : null}
          {line ? <path d={line} fill="none" stroke={colour} strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" /> : null}
          {dots.map((p) => dot(p, 6))}
        </g>
        {shown ? (
          <>
            <line x1={x(shown.t)} x2={x(shown.t)} y1="0" y2={H} stroke="var(--muted-foreground)" strokeOpacity="0.5" vectorEffect="non-scaling-stroke" />
            {dot(shown, 15, `color-mix(in oklab, ${colour} 30%, transparent)`)}
            {dot(shown, 9)}
          </>
        ) : null}
      </svg>
      <div className="mt-1.5 flex justify-between gap-2 text-xs text-muted-foreground">
        <span>{first}</span>
        <span data-nav-part="health-trend-readout" className={cn("tabular-nums", shown ? "font-medium text-foreground" : null)}>{shown ? shown.text : idle}</span>
        <span>{last}</span>
      </div>
    </div>
  );
}
