import { describe, expect, it } from "vitest";
import { createDictation, dictationLimits, dictationWords, microphoneProblem, recordingType, type DictationParts, type DictationState, type RecorderLike } from "../src/dictation";

/** A fake microphone, recorder and transcriber, with a clock that runs only when told. */
function rig(options: { refuse?: string; words?: string; failTranscribe?: boolean; mime?: string } = {}) {
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }];
  const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  const sent: Blob[] = [];
  let recorder: (RecorderLike & { started: number | undefined; emit(bytes: number): void }) | null = null;
  const parts: DictationParts = {
    getStream: () => (options.refuse ? Promise.reject(Object.assign(new Error("no"), { name: options.refuse })) : Promise.resolve({ getTracks: () => tracks })),
    makeRecorder: () => {
      const made = {
        mimeType: options.mime ?? "audio/webm;codecs=opus", ondataavailable: null, onstop: null, onerror: null, started: undefined as number | undefined,
        start(slice?: number) { this.started = slice; },
        stop() { this.onstop?.(); },
        emit(bytes: number) { this.ondataavailable?.({ data: new Blob([new Uint8Array(bytes)]) }); },
      } as RecorderLike & { started: number | undefined; emit(bytes: number): void };
      recorder = made;
      return made;
    },
    transcribe: async (audio) => {
      sent.push(audio);
      if (options.failTranscribe) throw new Error("service down");
      return options.words ?? "  two boiled eggs and toast ";
    },
    later: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    cancelLater: (handle) => { (handle as { live: boolean }).live = false; },
  };
  const states: DictationState[] = [];
  const heard: string[] = [];
  const control = createDictation(parts, (s) => states.push(s), (w) => heard.push(w));
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { control, tracks, timers, sent, heard, states, recorder: () => recorder!, settle, last: () => states.at(-1)! };
}

describe("Dictating a meal", () => {
  it("records on the first press and stops on the second; the words land for checking and the audio is dropped", async () => {
    const r = rig();
    r.control.start();
    expect(r.last().phase).toBe("starting");
    await r.settle();
    expect(r.last().phase).toBe("recording");
    expect(r.recorder().started).toBe(1000);
    r.recorder().emit(2000);
    r.recorder().emit(3000);
    expect(r.control.held).toBe(2);
    r.control.stop();
    expect(r.last().phase).toBe("transcribing");
    await r.settle();
    expect(r.heard).toEqual(["two boiled eggs and toast"]);
    expect(r.last()).toEqual({ phase: "idle", message: dictationWords.heard, error: false });
    // Sent once, with the recorder's own type, and nothing kept afterwards: no chunks, the microphone off, the timer gone.
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.size).toBe(5000);
    expect(r.sent[0]!.type).toBe("audio/webm;codecs=opus");
    expect(r.control.held).toBe(0);
    expect(r.tracks.every((t) => t.stopped)).toBe(true);
    expect(r.timers[0]!.live).toBe(false);
  });

  it("stops by itself at one minute and says so", async () => {
    const r = rig({ mime: "audio/mp4" });
    r.control.start();
    await r.settle();
    expect(r.timers[0]!.ms).toBe(60_000);
    expect(dictationLimits.ms).toBe(60_000);
    r.recorder().emit(1000);
    r.timers[0]!.fn();
    await r.settle();
    expect(r.heard).toHaveLength(1);
    expect(r.sent[0]!.type).toBe("audio/mp4");
    expect(r.last().message).toBe(`${dictationWords.minute} ${dictationWords.heard}`);
  });

  it("stops at 5 MB and sends nothing", async () => {
    const r = rig();
    r.control.start();
    await r.settle();
    r.recorder().emit(dictationLimits.bytes - 10);
    expect(r.last().phase).toBe("recording");
    r.recorder().emit(20);
    await r.settle();
    expect(r.sent).toHaveLength(0);
    expect(r.heard).toHaveLength(0);
    expect(r.last()).toEqual({ phase: "idle", message: dictationWords.tooBig, error: true });
    expect(r.control.held).toBe(0);
    expect(r.tracks[0]!.stopped).toBe(true);
  });

  it("says in one plain line when the browser refuses the microphone, and records nothing", async () => {
    const r = rig({ refuse: "NotAllowedError" });
    r.control.start();
    await r.settle();
    expect(r.last()).toEqual({ phase: "idle", message: dictationWords.refused, error: true });
    expect(dictationWords.refused).toContain("You can still type what you ate.");
    expect(r.sent).toHaveLength(0);
    expect(microphoneProblem({ name: "NotSupportedError" })).toBe(dictationWords.unsupported);
  });

  it("sends nothing for an empty recording, and says when the words could not be worked out", async () => {
    const empty = rig();
    empty.control.start();
    await empty.settle();
    empty.control.stop();
    await empty.settle();
    expect(empty.sent).toHaveLength(0);
    expect(empty.last().message).toBe(dictationWords.empty);

    const broken = rig({ failTranscribe: true });
    broken.control.start();
    await broken.settle();
    broken.recorder().emit(100);
    broken.control.stop();
    await broken.settle();
    expect(broken.heard).toHaveLength(0);
    expect(broken.last()).toEqual({ phase: "idle", message: dictationWords.failed, error: true });
    expect(broken.control.held).toBe(0);
  });

  it("drops everything when the page closes mid-recording", async () => {
    const r = rig();
    r.control.start();
    await r.settle();
    r.recorder().emit(100);
    r.control.close();
    await r.settle();
    expect(r.sent).toHaveLength(0);
    expect(r.control.held).toBe(0);
    expect(r.tracks[0]!.stopped).toBe(true);
  });

  it("picks webm with Opus where the browser has it, and mp4 on Safari", () => {
    expect(recordingType((t) => t.startsWith("audio/webm"))).toBe("audio/webm;codecs=opus");
    expect(recordingType((t) => t === "audio/mp4")).toBe("audio/mp4");
    expect(recordingType(() => false)).toBeUndefined();
  });
});
