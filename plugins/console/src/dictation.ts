// Dictating a meal on the Food page: press to record, press again to stop, and the words land in the field
// for the user to check. Nothing is logged here; the Add button does that. The audio stays in this page's
// memory only while it records and is sent once to bb's own voice service (the one set in bb's settings,
// through the plugin SDK's sdk.system.transcribeVoice), then dropped. It is never written to disk by the
// plugin and its words are never logged. Works with Safari on iOS (audio/mp4) and Chrome on the Mac (webm).
//
// The recorder, the microphone and the transcriber come in as parts, so a test can drive it with fakes.

export const dictationLimits = { ms: 60_000, bytes: 5 * 1024 * 1024 } as const;

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing";
export type DictationState = { phase: DictationPhase; message: string | null; error: boolean };

/** The part of MediaRecorder this uses. */
export type RecorderLike = {
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  start(timeslice?: number): void;
  stop(): void;
};
export type StreamLike = { getTracks(): Array<{ stop(): void }> };

export type DictationParts = {
  /** Asks for the microphone. Called straight from the button press, with nothing awaited before it (iOS needs that). */
  getStream(): Promise<StreamLike>;
  makeRecorder(stream: StreamLike): RecorderLike;
  /** Turns the recording into words. */
  transcribe(audio: Blob): Promise<string>;
  later(fn: () => void, ms: number): unknown;
  cancelLater(handle: unknown): void;
};

export const dictationWords = {
  refused: "The browser did not allow the microphone, so dictation is off. You can still type what you ate.",
  unsupported: "This browser cannot record here, so dictation is off. You can still type what you ate.",
  empty: "Nothing was recorded. Try again, or type what you ate.",
  tooBig: "That recording was larger than 5 MB, so it was not sent. Keep it under a minute.",
  failed: "The words could not be worked out. Try again, or type what you ate.",
  minute: "Stopped at one minute.",
  heard: "Check the words, then press Add.",
  nothing: "No words were heard. Try again, or type what you ate.",
} as const;

/** Why the microphone could not start, in one plain line. */
export function microphoneProblem(error: unknown): string {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return dictationWords.refused;
  if (name === "NotFoundError" || name === "NotSupportedError" || name === "TypeError") return dictationWords.unsupported;
  return dictationWords.refused;
}

export function createDictation(parts: DictationParts, onState: (state: DictationState) => void, onWords: (words: string) => void) {
  let state: DictationState = { phase: "idle", message: null, error: false };
  let stream: StreamLike | null = null;
  let recorder: RecorderLike | null = null;
  let chunks: Blob[] = [];
  let size = 0;
  let timer: unknown = null;
  let stoppedBy: "press" | "minute" | "size" | null = null;
  let closed = false;

  const set = (next: DictationState) => {
    state = next;
    if (!closed) onState(state);
  };
  const release = () => {
    if (timer !== null) parts.cancelLater(timer);
    timer = null;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    recorder = null;
    chunks = [];
    size = 0;
  };

  async function finish(type: string) {
    const audio = new Blob(chunks, { type });
    const reason = stoppedBy;
    release();
    if (reason === "size" || audio.size > dictationLimits.bytes) return set({ phase: "idle", message: dictationWords.tooBig, error: true });
    if (audio.size === 0) return set({ phase: "idle", message: dictationWords.empty, error: true });
    set({ phase: "transcribing", message: null, error: false });
    try {
      const words = (await parts.transcribe(audio)).trim();
      if (closed) return;
      if (!words) return set({ phase: "idle", message: dictationWords.nothing, error: true });
      onWords(words);
      set({ phase: "idle", message: reason === "minute" ? `${dictationWords.minute} ${dictationWords.heard}` : dictationWords.heard, error: false });
    } catch {
      set({ phase: "idle", message: dictationWords.failed, error: true });
    }
  }

  function stop(by: "press" | "minute" | "size" = "press") {
    if (!recorder || state.phase !== "recording") return;
    stoppedBy = by;
    try {
      recorder.stop();
    } catch {
      void finish(recorder.mimeType || "audio/webm");
    }
  }

  /** Called from the button press. The microphone is asked for at once, before anything is awaited. */
  function start() {
    if (state.phase !== "idle") return;
    stoppedBy = null;
    let asked: Promise<StreamLike>;
    try {
      asked = parts.getStream();
    } catch (error) {
      set({ phase: "idle", message: microphoneProblem(error), error: true });
      return;
    }
    set({ phase: "starting", message: null, error: false });
    asked.then((got) => {
      if (closed) {
        got.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = got;
      let made: RecorderLike;
      try {
        made = parts.makeRecorder(got);
      } catch {
        release();
        return set({ phase: "idle", message: dictationWords.unsupported, error: true });
      }
      recorder = made;
      made.ondataavailable = (event) => {
        if (!event.data || event.data.size === 0) return;
        chunks.push(event.data);
        size += event.data.size;
        if (size > dictationLimits.bytes) stop("size");
      };
      made.onstop = () => void finish(made.mimeType || "audio/webm");
      made.onerror = () => {
        release();
        set({ phase: "idle", message: dictationWords.failed, error: true });
      };
      made.start(1000);
      timer = parts.later(() => stop("minute"), dictationLimits.ms);
      set({ phase: "recording", message: null, error: false });
    }, (error) => {
      set({ phase: "idle", message: microphoneProblem(error), error: true });
    });
  }

  /** The page is going away: stop the microphone and drop anything recorded. */
  function close() {
    closed = true;
    if (recorder) {
      recorder.onstop = null;
      try { recorder.stop(); } catch { /* already stopped */ }
    }
    release();
  }

  return { start, stop: () => stop("press"), close, get state() { return state; }, get held() { return chunks.length; } };
}
export type Dictation = ReturnType<typeof createDictation>;

/** The recording type this browser can make: webm with Opus in Chrome, mp4 in Safari on iOS. */
export function recordingType(isSupported: (type: string) => boolean): string | undefined {
  return ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/aac"].find((type) => {
    try { return isSupported(type); } catch { return false; }
  });
}

/** The browser's own parts. `transcribe` is bb's voice service, through the plugin SDK. */
export function browserParts(transcribe: (audio: File) => Promise<string>): DictationParts {
  return {
    getStream: () => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        return Promise.reject(Object.assign(new Error("unsupported"), { name: "NotSupportedError" }));
      }
      return navigator.mediaDevices.getUserMedia({ audio: true });
    },
    makeRecorder: (stream) => {
      const type = recordingType((t) => MediaRecorder.isTypeSupported(t));
      return new MediaRecorder(stream as MediaStream, type ? { mimeType: type } : undefined) as unknown as RecorderLike;
    },
    transcribe: (audio) => {
      const type = audio.type || "audio/webm";
      const name = /mp4|aac|m4a/.test(type) ? "meal.m4a" : "meal.webm";
      return transcribe(new File([audio], name, { type }));
    },
    later: (fn, ms) => window.setTimeout(fn, ms),
    cancelLater: (handle) => window.clearTimeout(handle as number),
  };
}
