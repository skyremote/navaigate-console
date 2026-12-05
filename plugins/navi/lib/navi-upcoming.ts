// Upcoming calendar meetings: what the dropdown lists and when bb offers to
// record. Pure functions with no Node or browser imports, so the server, the
// frontend and the tests share them.

/** One calendar event as the Navi app reports it. */
export interface UpcomingEvent {
  /** Event identifier plus start time: a repeating meeting has one key per occurrence. */
  key: string;
  title: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  /** Other people on the invite, by display name. */
  attendees: string[];
  /** The user declined this invite. */
  declined: boolean;
  calendar: string;
}

/**
 * Whether bb can read the calendar through Navi.
 * - granted: events are real.
 * - needed: the user has not been asked yet.
 * - denied: the user refused, or the Mac restricts it.
 * - unsupported: Navi runs on a system with no calendar reader.
 * - update-needed: the installed Navi is too old to answer.
 * - offline: Navi is not running on this Mac.
 */
export type CalendarAccess = "granted" | "needed" | "denied" | "unsupported" | "update-needed" | "offline";

export type UpcomingPhase = "now" | "soon" | "later";

export interface UpcomingItem extends UpcomingEvent {
  phase: UpcomingPhase;
}

export interface UpcomingPlan {
  /** Meetings to list under "Coming up", soonest first. */
  list: UpcomingItem[];
  /** The meeting to offer a recording for right now, or null. */
  prompt: UpcomingItem | null;
}

/** A meeting counts as "soon" from this long before it starts. */
export const SOON_MS = 10 * 60_000;
/** The offer appears this long before the start. */
export const PROMPT_LEAD_MS = 60_000;
/** The offer stays this long after the start, or until the meeting ends if that is sooner. */
export const PROMPT_STAY_MS = 10 * 60_000;
/** Rows shown under "Coming up". */
export const LIST_LIMIT = 5;

function phaseOf(event: UpcomingEvent, nowMs: number): UpcomingPhase {
  if (event.startMs <= nowMs) return "now";
  return event.startMs - nowMs <= SOON_MS ? "soon" : "later";
}

/**
 * Decides what to show. All-day events and declined invites are never listed.
 * The offer needs at least one other attendee, so a private calendar block
 * (lunch, focus time) is listed but never prompts. While Navi records, or is
 * finishing a recording, there is no offer.
 */
export function planUpcoming(
  events: readonly UpcomingEvent[],
  nowMs: number,
  options: { recording?: boolean; dismissed?: ReadonlySet<string> } = {},
): UpcomingPlan {
  const live = events
    .filter((event) => !event.allDay && !event.declined && event.endMs > nowMs && event.endMs > event.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
    .map((event) => ({ ...event, phase: phaseOf(event, nowMs) }));

  let prompt: UpcomingItem | null = null;
  if (!options.recording) {
    for (const item of live) {
      if (item.attendees.length === 0 || options.dismissed?.has(item.key)) continue;
      const from = item.startMs - PROMPT_LEAD_MS;
      const until = Math.min(item.endMs, item.startMs + PROMPT_STAY_MS);
      // Back-to-back meetings: the one that started last wins.
      if (nowMs >= from && nowMs < until && (!prompt || item.startMs >= prompt.startMs)) prompt = item;
    }
  }
  return { list: live.slice(0, LIST_LIMIT), prompt };
}

function clock(ms: number): string {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function minutes(ms: number): number {
  return Math.max(1, Math.round(ms / 60_000));
}

/** The line under a meeting's title: when it is, how long, and who with. */
export function describeUpcoming(item: UpcomingItem, nowMs: number): string {
  const who = item.attendees.slice(0, 2).join(", ");
  let when: string;
  if (item.phase === "now") when = `Now · ends ${clock(item.endMs)}`;
  else if (item.phase === "soon") when = `Starts in ${minutes(item.startMs - nowMs)} min`;
  else when = `${clock(item.startMs)} · ${minutes(item.endMs - item.startMs)} min`;
  return who ? `${when} · ${who}` : when;
}

/** Keeps only dismissals that can still matter, so the stored list stays small. */
export function pruneDismissed(dismissed: Iterable<string>, events: readonly UpcomingEvent[]): string[] {
  const known = new Set(events.map((event) => event.key));
  return [...dismissed].filter((key) => known.has(key));
}
