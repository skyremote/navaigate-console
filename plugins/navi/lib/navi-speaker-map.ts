// Matching separated voices to transcript lines. Pure functions with no Node
// or browser imports, so the server, the frontend and the tests share them.

/** One word from the speech service, with the voice it was heard in. */
export interface HeardWord {
  startMs: number;
  endMs: number;
  /** The service's own id for the voice, for example "speaker_0". */
  speaker: string;
}

/** One transcript line as Navi stores it. */
export interface MapLine {
  /** Index in Navi's stored transcript; speaker names are saved against it. */
  lineIndex: number;
  atMs: number;
  /** "you" (the microphone) or "them" (the computer's call sound). */
  who: string;
  text: string;
}

export interface SeparatedSpeaker {
  /** The service's id for the voice. */
  id: string;
  /** "Speaker 1", "Speaker 2", in the order the voices first speak. */
  label: string;
  /** Lines this voice speaks. */
  lines: number;
  /** Up to two things this voice said, to help put a name to it. */
  samples: string[];
}

export interface SpeakerMap {
  speakers: SeparatedSpeaker[];
  /** One entry per labelled line: the stored line index and the voice id. */
  assignments: { lineIndex: number; speaker: string }[];
}

/**
 * Which side of a call to separate.
 * - "them": the computer's call sound holds the other people, so only "Them"
 *   lines are split and your own lines stay "You".
 * - "all": everyone was heard through the microphone (a room, or a call on
 *   another computer), so every line is split.
 */
export type SeparateSide = "them" | "all";

/** A call with no "Them" lines was heard through the microphone only. */
export function sideFor(lines: readonly MapLine[]): SeparateSide {
  return lines.some((line) => line.who === "them") ? "them" : "all";
}

/** A line with no later line is taken to last this long. */
const LAST_LINE_MS = 15_000;
const SAMPLE_CHARS = 90;

/**
 * Gives each line the voice that speaks for longest inside it. A line runs
 * from its own start to the start of the next line from the same side of the
 * call: the two sides are recorded apart and overlap in time, so a "You" line
 * must not cut a "Them" line short. Lines where the service heard no words
 * stay unlabelled.
 */
export function mapSpeakers(lines: readonly MapLine[], words: readonly HeardWord[], side: SeparateSide): SpeakerMap {
  const ordered = (side === "them" ? lines.filter((line) => line.who === "them") : [...lines]).sort(
    (a, b) => a.atMs - b.atMs || a.lineIndex - b.lineIndex,
  );
  const heard = [...words].filter((word) => word.speaker && word.endMs > word.startMs).sort((a, b) => a.startMs - b.startMs);
  const assignments: SpeakerMap["assignments"] = [];
  const found = new Map<string, SeparatedSpeaker>();
  let from = 0;

  ordered.forEach((line, position) => {
    const start = line.atMs;
    const end = position + 1 < ordered.length ? Math.max(ordered[position + 1]!.atMs, start + 1) : start + LAST_LINE_MS;
    while (from < heard.length && heard[from]!.endMs <= start) from += 1;
    const spoken = new Map<string, number>();
    for (let index = from; index < heard.length && heard[index]!.startMs < end; index += 1) {
      const word = heard[index]!;
      const overlap = Math.min(word.endMs, end) - Math.max(word.startMs, start);
      if (overlap > 0) spoken.set(word.speaker, (spoken.get(word.speaker) ?? 0) + overlap);
    }
    let best: string | null = null;
    let longest = 0;
    for (const [speaker, ms] of spoken) {
      if (ms > longest) {
        best = speaker;
        longest = ms;
      }
    }
    if (best === null) return;
    assignments.push({ lineIndex: line.lineIndex, speaker: best });
    let entry = found.get(best);
    if (!entry) {
      entry = { id: best, label: `Speaker ${found.size + 1}`, lines: 0, samples: [] };
      found.set(best, entry);
    }
    entry.lines += 1;
    const text = line.text.trim();
    if (entry.samples.length < 2 && text.length >= 20) {
      entry.samples.push(text.length > SAMPLE_CHARS ? `${text.slice(0, SAMPLE_CHARS).trimEnd()}…` : text);
    }
  });

  return { speakers: [...found.values()], assignments };
}

/**
 * Turns the map into the names to save. A voice the user left unnamed keeps
 * its "Speaker N" label, so the separation still shows.
 */
export function namedLabels(map: SpeakerMap, names: Readonly<Record<string, string>>): { lineIndex: number; name: string }[] {
  const nameOf = new Map(map.speakers.map((speaker) => [speaker.id, (names[speaker.id] ?? "").trim() || speaker.label]));
  return map.assignments.map(({ lineIndex, speaker }) => ({ lineIndex, name: nameOf.get(speaker) ?? speaker }));
}

/** What sending this much audio is likely to cost, in US dollars, at the service's listed hourly rate. */
export function estimateCostUsd(seconds: number, usdPerHour = 0.22): number {
  return Math.max(0.01, Math.round((seconds / 3600) * usdPerHour * 100) / 100);
}
