// The places of the BB Health tab besides Overview and Food: Recovery, Sleep, Strain and Workouts, each for the
// day chosen on the day strip above. They only show what the card and its feeds already hold; nothing here
// makes up a new measure. The iPhone app's Recovery, Sleep, Strain and Workouts screens are the model.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { readSnap, writeSnap } from "./snapshot";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server";
import type { MacWorkouts } from "../server-navfit-mac";
import { bandWords, type LastNightResult } from "../server-recovery";
import type { SleepResult, StrainResult } from "../navfit-scores";
import { Ring, ensureHealthStyle } from "./health-parts";
import { dayTime, stepsForFullStrain, workoutMinutesForFullStrain } from "./health-view";
import { cn } from "@/lib/utils";
import { places, type Place } from "./navfit-food-view";
import { display } from "./shared";

const whole = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
const weight = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 });
const shortDay = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const hm = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};
const surface = "nav-hl-surface flex flex-col gap-1 px-3 py-2.5";
const tint = (colour: string) => ({ ["--tint" as string]: colour });

/** The row of places at the top of the tab, with a way back to Overview from any other place. */
export function PlaceRow({ place, onChoose }: { place: Place; onChoose: (place: Place) => void }) {
  return (
    <div data-nav-part="health-places" className="flex min-w-0 flex-wrap items-center gap-2">
      {place === "overview" ? null : (
        <button type="button" data-nav-part="health-back" onClick={() => onChoose("overview")} aria-label="Back to Overview"
          className="nav-hl-btn inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span aria-hidden className="text-sm leading-none">‹</span> Overview
        </button>
      )}
      {/* Wraps onto a second line on a phone, so no place is ever hidden off the edge. */}
      <div role="group" aria-label="Health places" className="flex min-w-0 flex-wrap items-center gap-0.5 rounded-[10px] bg-muted p-1">
        {places.map((p) => {
          const on = p.id === place;
          return (
            <button key={p.id} type="button" data-value={p.id} aria-pressed={on} onClick={() => onChoose(p.id)}
              className={cn("inline-flex min-h-7 items-center whitespace-nowrap rounded-md px-2.5 text-[12px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on ? "bg-card text-foreground shadow-sm ring-1 ring-border" : "text-muted-foreground hover:text-foreground")}>
              {p.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A figure with its name and one quiet line, for the two or three facts under a place's ring. */
function Fact({ title, value, line, colour }: { title: string; value: string; line?: ReactNode; colour: string }) {
  return (
    <div data-nav-part="health-fact" className={surface} style={tint(colour)}>
      <span className="text-xs text-muted-foreground">{title}</span>
      <span className="text-lg font-medium leading-6 tabular-nums" style={display}>{value}</span>
      {line ? <span className="text-xs text-muted-foreground">{line}</span> : null}
    </div>
  );
}

function PlaceHead({ ring, children }: { ring: ReactNode; children: ReactNode }) {
  return (
    <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,180px)_1fr]">
      <div className="mx-auto w-full max-w-[180px]">{ring}</div>
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
    </div>
  );
}

// MARK: - Recovery

/** NavFit's Recovery for the night: the number and its word, the five parts against the user's usual, the week as a count, and Oura's own score as one quiet line. */
export function RecoveryPlace({ value, night, built = null, standIn, week, lines, readiness, colour, summary, trend }: {
  /** The shown version's night: v2, or v3 once main switches (the same fields). */
  value: number | null; night: Pick<LastNightResult, "display" | "band" | "coverage" | "parts" | "version"> | null; standIn: { day: string; value: number } | null; week: string | null;
  /** The "Built from" line of the number shown. */
  built?: string | null;
  lines: string[]; readiness: number | null; colour: string; summary: ReactNode; trend: ReactNode;
}) {
  ensureHealthStyle();
  const leads = night?.display != null;
  const word = leads && night!.band ? bandWords[night!.band] : null;
  return (
    <div data-nav-part="health-recovery-place" className="flex flex-col gap-3">
      <PlaceHead ring={<Ring value={value} label="Recovery" note={word ?? undefined} colour={colour} />}>
        <p className="px-1 text-[13px] leading-snug">
          {leads ? <>Recovery <span className="tabular-nums">{night!.display}</span>{word ? <>, <span className="font-medium">{word}</span></> : null}. {night!.coverage}.</>
            : standIn ? <>Recovery <span className="tabular-nums">{standIn.value}</span> is from {shortDay.format(dayTime(standIn.day))}: last night had too little data for a NavFit score.</>
            : <>No NavFit Recovery score for this night.</>}
        </p>
        <p className="px-1 text-xs text-muted-foreground">NavFit{built ? `, built from ${built}` : ""}{night ? ` · formula ${night.version}` : ""}</p>
        {readiness === null ? null : <p data-nav-part="health-recovery-oura" className="px-1 text-xs text-muted-foreground">Oura readiness <span className="tabular-nums text-foreground">{readiness}</span> (Oura, two weeks)</p>}
      </PlaceHead>
      {night?.parts.length ? (
        <div data-nav-part="health-recovery-parts" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {night.parts.map((part) => (
            <Fact key={part.signal} title={part.title} value={part.rawText} colour={colour} line={<>Usual {part.usualText} · {part.phrase}</>} />
          ))}
        </div>
      ) : null}
      {summary}
      {week || lines.length ? (
        <div data-nav-part="health-recovery-week-place" className={surface} style={tint(colour)}>
          <p className="text-[13px] font-medium" style={display}>{week ?? "This week: no scored nights."}</p>
          {lines.map((line) => <p key={line} className="text-xs text-muted-foreground">{line}</p>)}
        </div>
      ) : null}
      {trend}
    </div>
  );
}

// MARK: - Sleep

type Night = { bedStart?: string; bedEnd?: string; inBedSeconds?: number; latencySeconds?: number; deepSeconds?: number; remSeconds?: number; lightSeconds?: number; awakeSeconds?: number };
const stageTones = { deep: "var(--attention, #4876ed)", rem: "var(--pr-merged, #9275d5)", light: "color-mix(in oklab, var(--attention, #4876ed) 45%, var(--muted-foreground))", awake: "var(--warning, #b56d38)" };

/** NavFit's Sleep (s1) with its parts and what it was built from, Oura's own score as one quiet line, time asleep and in bed, the stages when Oura gave them, and the sleep tiles. */
export function SleepPlace({ score, sleep = null, ouraScore = null, asleep, asleepSource, night, colour, summary, tiles, trend }: {
  score: number | null; asleep: number | null; asleepSource: string | null; night: Night | null | undefined; colour: string;
  /** NavFit's Sleep s1 for the night, with its parts. */
  sleep?: SleepResult | null;
  /** Oura's own sleep score, said under its own name. */
  ouraScore?: number | null;
  summary: ReactNode; tiles: ReactNode; trend: ReactNode;
}) {
  ensureHealthStyle();
  const stages = night ? ([["Deep", night.deepSeconds, stageTones.deep], ["REM", night.remSeconds, stageTones.rem], ["Light", night.lightSeconds, stageTones.light], ["Awake", night.awakeSeconds, stageTones.awake]] as const)
    .filter(([, seconds]) => typeof seconds === "number") : [];
  const total = stages.reduce((sum, [, seconds]) => sum + (seconds ?? 0), 0);
  const bed = night?.bedStart && night?.bedEnd ? `${clock.format(new Date(night.bedStart))} to ${clock.format(new Date(night.bedEnd))}` : null;
  return (
    <div data-nav-part="health-sleep-place" className="flex flex-col gap-3">
      <PlaceHead ring={<Ring value={score} label="Sleep" note={sleep ? sleep.band : undefined} colour={colour} />}>
        <p className="px-1 text-xs text-muted-foreground">NavFit{sleep ? `, built from ${sleep.built}` : ""} · formula s1{ouraScore === null ? "" : ` · Oura sleep score ${ouraScore}`}</p>
        <div className="grid grid-cols-2 gap-2">
          <Fact title="Time asleep" value={asleep === null ? "No reading" : hm(asleep)} line={asleepSource ?? undefined} colour={colour} />
          <Fact title="Time in bed" value={typeof night?.inBedSeconds === "number" ? hm(night.inBedSeconds) : "No reading"} line={bed ?? undefined} colour={colour} />
        </div>
        {typeof night?.latencySeconds === "number" ? <p className="px-1 text-xs text-muted-foreground">Fell asleep in {whole.format(Math.round(night.latencySeconds / 60))} min</p> : null}
      </PlaceHead>
      {sleep?.parts.length ? (
        <div data-nav-part="health-sleep-parts" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {sleep.parts.map((part) => (
            <Fact key={part.key} title={part.title} value={part.reading} colour={colour} line={<>{part.usual} · {part.phrase}</>} />
          ))}
        </div>
      ) : null}
      {total > 0 ? (
        <div data-nav-part="health-sleep-stages" className={surface} style={tint(colour)}>
          <p className="flex items-baseline justify-between text-[13px]"><span className="font-medium" style={display}>Stages</span><span className="text-xs text-muted-foreground">Oura</span></p>
          <div aria-hidden className="mt-1 flex h-2.5 overflow-hidden rounded-full">
            {stages.map(([name, seconds, tone]) => <span key={name} style={{ width: `${((seconds ?? 0) / total) * 100}%`, background: tone }} />)}
          </div>
          <ul className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-muted-foreground sm:grid-cols-4">
            {stages.map(([name, seconds, tone]) => (
              <li key={name} className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block size-2 rounded-full" style={{ background: tone }} />
                <span className="text-foreground">{name}</span> <span className="tabular-nums">{hm(seconds ?? 0)}</span></li>
            ))}
          </ul>
        </div>
      ) : <p className="px-1 text-xs text-muted-foreground">Oura gave no sleep stages for this night.</p>}
      {summary}
      {tiles}
      {trend}
    </div>
  );
}

const workoutsFailed = "BB could not read NavFit’s workouts. It will try again when you come back to this tab.";

// MARK: - Strain

type DaySession = MacWorkouts["sessions"][number];

/**
 * Strain: the number and what it was built from. With the Watch's heart rate (t2): the heart-rate zones,
 * NavFit sessions and steps behind it. Without (v1): the steps and workout minutes behind it, half each.
 * Then the day's workouts.
 */
export function StrainPlace({ value, strain = null, steps, stepsSource, appleMinutes, navfitMinutes, appleCount, sessions, failed = false, colour, summary, trend }: {
  value: number | null; steps: number | null; stepsSource: string | null; appleMinutes: number | null; navfitMinutes: number;
  /** NavFit's Strain for the day (t2, or v1 without Watch heart rate), with its parts. */
  strain?: StrainResult | null;
  appleCount: number | null; sessions: DaySession[] | null; failed?: boolean; colour: string; summary: ReactNode; trend: ReactNode;
}) {
  ensureHealthStyle();
  const minutes = (appleMinutes ?? 0) + navfitMinutes;
  const stepPoints = steps === null ? 0 : Math.round(Math.min(1, steps / stepsForFullStrain) * 50);
  const minutePoints = Math.round(Math.min(1, minutes / workoutMinutesForFullStrain) * 50);
  return (
    <div data-nav-part="health-strain-place" className="flex flex-col gap-3">
      <PlaceHead ring={<Ring value={value} label="Strain" colour={colour} />}>
        {strain?.version === "t2" ? (
          <>
            <div data-nav-part="health-strain-parts" className="grid grid-cols-2 gap-2">
              {strain.parts.map((part) => <Fact key={part.key} title={part.title} value={part.reading} line={<>{part.usual} · {part.phrase}</>} colour={colour} />)}
            </div>
            <p className="px-1 text-xs text-muted-foreground">
              NavFit, built from {strain.built} · formula t2. Each minute in heart-rate zone 1 to 5 counts 1 to 5 points, a NavFit session adds minutes × effort ÷ 5, and 200 steps add a point; your usual day reads 50.
            </p>
          </>
        ) : (
        <>
        <div className="grid grid-cols-2 gap-2">
          <Fact title="Steps" value={steps === null ? "No reading" : whole.format(steps)} line={`${stepPoints} of 50 points${stepsSource ? ` · ${stepsSource}` : ""}`} colour={colour} />
          <Fact title="Workouts" value={`${whole.format(minutes)} min`} line={`${minutePoints} of 50 points`} colour={colour} />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          Strain is BB’s own figure: half from steps (10,000 fills that half) and half from workout minutes (60 fills that half).
          {navfitMinutes > 0 ? ` ${whole.format(navfitMinutes)} of the minutes are NavFit workouts Apple Health does not have.` : ""}
          {strain?.version === "v1" ? " This day has no heart rate from the Watch." : ""}
        </p>
        </>
        )}
      </PlaceHead>
      <DayWorkouts sessions={sessions} appleCount={appleCount} appleMinutes={appleMinutes} colour={colour} failed={failed} />
      {summary}
      {trend}
    </div>
  );
}

function DayWorkouts({ sessions, appleCount, appleMinutes, colour, failed = false }: { sessions: DaySession[] | null; appleCount: number | null; appleMinutes: number | null; colour: string; failed?: boolean }) {
  const apple = appleCount !== null && appleCount > 0;
  return (
    <div data-nav-part="health-day-workouts" className={surface} style={tint(colour)}>
      <p className="text-[13px] font-medium" style={display}>Workouts this day</p>
      {apple ? <p className="text-xs text-muted-foreground">Apple Health: {whole.format(appleCount!)} workout{appleCount === 1 ? "" : "s"}{appleMinutes ? `, ${whole.format(appleMinutes)} min` : ""}</p> : null}
      {sessions?.length ? sessions.map((session) => <SessionLine key={session.id} session={session} />) : null}
      {!apple && !sessions?.length ? <p className="text-xs text-muted-foreground">{failed ? workoutsFailed : sessions === null ? "Reading NavFit’s workouts…" : "No workouts on this day."}</p> : null}
    </div>
  );
}

function SessionLine({ session }: { session: DaySession }) {
  return (
    <p data-nav-part="health-session" className="flex flex-wrap gap-x-2 text-[13px] text-muted-foreground">
      <span className="tabular-nums">{session.label}</span>
      <span className="font-medium text-foreground">{session.name}</span>
      <span className="tabular-nums">{[
        `${session.sets} set${session.sets === 1 ? "" : "s"}, ${weight.format(session.kg)} kg in total`,
        session.effort === null ? "effort not given" : `effort ${session.effort} of 10`,
        session.running ? "still going" : session.minutes === null ? null : `${session.minutes} min${session.matched ? "" : ", adds to Strain"}`,
      ].filter(Boolean).join(" · ")}</span>
    </p>
  );
}

/** NavFit's workouts from the phones, read only: this day's sessions and Apple Health's, the last 30 days, and the plans. */
export function WorkoutsPlace({ day, detail, appleCount, appleMinutes, colour }: {
  day: string; detail: MacWorkouts | null | "failed"; appleCount: number | null; appleMinutes: number | null; colour: string;
}) {
  ensureHealthStyle();
  if (detail === "failed") return <p className="px-1 text-[13px] text-muted-foreground" role="status">{workoutsFailed}</p>;
  const sessions = detail?.sessions ?? null;
  const thisDay = sessions?.filter((session) => session.day === day) ?? null;
  const earlier = sessions?.filter((session) => session.day !== day && session.day < day) ?? [];
  return (
    <div data-nav-part="health-workouts-place" className="flex flex-col gap-3">
      <DayWorkouts sessions={thisDay} appleCount={appleCount} appleMinutes={appleMinutes} colour={colour} />
      <div data-nav-part="health-workouts-history" className={surface} style={tint(colour)}>
        <p className="text-[13px] font-medium" style={display}>History <span className="font-normal text-muted-foreground">· the last 30 days in NavFit</span></p>
        {earlier.length ? earlier.map((session) => <SessionLine key={session.id} session={session} />)
          : <p className="text-xs text-muted-foreground">{detail ? "No earlier workouts in the last 30 days." : "Reading NavFit’s workouts…"}</p>}
      </div>
      <div data-nav-part="health-workouts-plans" className={surface} style={tint(colour)}>
        <p className="text-[13px] font-medium" style={display}>Plans</p>
        {detail?.plans.length ? detail.plans.map((plan) => (
          <div key={plan.id} data-nav-part="health-plan" className="border-t border-border pt-1.5 first:border-t-0 first:pt-0">
            <p className="text-[13px]"><span className="font-medium">{plan.name}</span>
              <span className="text-muted-foreground"> · {plan.exercises} exercise{plan.exercises === 1 ? "" : "s"} · {plan.sets} set{plan.sets === 1 ? "" : "s"}</span></p>
            {plan.names.length ? <p className="text-xs text-muted-foreground">{plan.names.join(", ")}</p> : null}
          </div>
        )) : <p className="text-xs text-muted-foreground">{detail ? "No plans yet. Plans are made in NavFit on the phone." : "Reading NavFit’s plans…"}</p>}
        <p className="text-xs text-muted-foreground">Read only here. Start and change workouts in NavFit on the phone.</p>
      </div>
    </div>
  );
}

/** Reads NavFit's sessions and plans for the Strain and Workouts places, again whenever the tab comes back into view. */
export function useWorkoutsDetail(on: boolean): MacWorkouts | null | "failed" {
  const rpc = useRpc<typeof rpcContract>();
  const client = useRef(rpc);
  client.current = rpc;
  // Starts from the copy saved on the last visit (src/snapshot.ts); the fresh answer replaces it.
  const [detail, setDetail] = useState<MacWorkouts | null | "failed">(() => readSnap<MacWorkouts>("navfit_workouts_detail")?.value ?? null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    // A failed read says so instead of "Reading…" for ever; the last good answer stays on screen.
    const read = () => void client.current.call("navfit_workouts_detail", null).then(
      (value) => { if (value) writeSnap("navfit_workouts_detail", value); if (alive) setDetail(value ?? null); },
      () => { if (alive) setDetail((current) => (current && current !== "failed" ? current : "failed")); });
    read();
    const again = () => { if (document.visibilityState !== "hidden") read(); };
    document.addEventListener("visibilitychange", again);
    return () => { alive = false; document.removeEventListener("visibilitychange", again); };
  }, [on]);
  return detail;
}
