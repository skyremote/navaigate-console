// Separating the speakers of one call with a speech service (ElevenLabs).
//
// The Navi app can keep a call's audio for a few days (off unless the user
// turns it on). This module finds that file, takes the side of the call that
// needs separating, sends it only when the user asks, and returns who spoke
// each word. Nothing here runs by itself, and no audio leaves this computer
// until `separateSpeakers` is called.
import { createReadStream, createWriteStream, openAsBlob } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import type { HeardWord } from "./navi-speaker-map";

export const SPEECH_SERVICE = "https://api.elevenlabs.io";
const MODEL = "scribe_v2";
/** The format the Navi app writes: 16-bit samples at 16 kHz. */
const RATE = 16_000;
const SAMPLE_BYTES = 2;
/** Longest wait for the service to answer; a two-hour call takes several minutes. */
const REQUEST_MS = 45 * 60_000;

export interface CallAudio {
  path: string;
  seconds: number;
  channels: number;
  /** When the Navi app last wrote the file, as epoch milliseconds. */
  savedAtMs: number;
  /** Where the samples start in the file, and how many bytes of them there are. */
  dataOffset: number;
  dataBytes: number;
}

function dataFolder(db: string): string {
  const path = db.startsWith("~/") ? join(homedir(), db.slice(2)) : resolve(db);
  return dirname(path);
}

/** Where the Navi app keeps the audio of one call. */
export function callAudioPath(db: string, noteId: string): string {
  return join(dataFolder(db), "call-audio", `${noteId}.wav`);
}

/**
 * Reads the kept audio's header. Returns null when there is no file, or when
 * it is not the 16-bit 16 kHz recording the Navi app writes.
 */
export async function callAudio(db: string, noteId: string): Promise<CallAudio | null> {
  const path = callAudioPath(db, noteId);
  let file;
  try {
    file = await open(path, "r");
  } catch {
    return null;
  }
  try {
    const info = await file.stat();
    const head = Buffer.alloc(Math.min(info.size, 4096));
    await file.read(head, 0, head.length, 0);
    if (head.length < 44 || head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return null;
    let channels = 0;
    let offset = 12;
    while (offset + 8 <= head.length) {
      const id = head.toString("latin1", offset, offset + 4);
      const size = head.readUInt32LE(offset + 4);
      if (id === "fmt ") {
        const format = head.readUInt16LE(offset + 8);
        channels = head.readUInt16LE(offset + 10);
        const rate = head.readUInt32LE(offset + 12);
        const bits = head.readUInt16LE(offset + 22);
        if (format !== 1 || rate !== RATE || bits !== 16 || channels < 1 || channels > 2) return null;
      } else if (id === "data") {
        if (!channels) return null;
        const dataOffset = offset + 8;
        // A header written before the call ended may carry a wrong size; the file's own length is the truth.
        const dataBytes = Math.max(0, info.size - dataOffset);
        const frame = channels * SAMPLE_BYTES;
        return {
          path,
          channels,
          seconds: Math.floor(dataBytes / frame / RATE),
          savedAtMs: info.mtimeMs,
          dataOffset,
          dataBytes: dataBytes - (dataBytes % frame),
        };
      }
      offset += 8 + size + (size % 2);
    }
    return null;
  } finally {
    await file.close();
  }
}

/** Keeps one channel of a two-channel sample stream, whatever the chunk boundaries. */
function oneChannel(channel: number): Transform {
  const frame = 2 * SAMPLE_BYTES;
  let carry: Buffer = Buffer.alloc(0);
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const input = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const frames = Math.floor(input.length / frame);
      const output = Buffer.allocUnsafe(frames * SAMPLE_BYTES);
      for (let index = 0; index < frames; index += 1) {
        input.copy(output, index * SAMPLE_BYTES, index * frame + channel * SAMPLE_BYTES, index * frame + (channel + 1) * SAMPLE_BYTES);
      }
      carry = input.subarray(frames * frame);
      done(null, output);
    },
  });
}

interface ServiceWord {
  start?: number | null;
  end?: number | null;
  type?: string;
  speaker_id?: string | null;
}

/**
 * Sends one side of a call to the speech service and returns who spoke each
 * word. `channel` 0 is the microphone and 1 is the computer's call sound; a
 * one-channel file is sent as it is. The side is copied to a private temp
 * file first and that copy is removed afterwards, whatever happens.
 */
export async function separateSpeakers(
  audio: CallAudio,
  channel: 0 | 1,
  apiKey: string,
  options: { baseUrl?: string; signal?: AbortSignal } = {},
): Promise<HeardWord[]> {
  const folder = await mkdtemp(join(tmpdir(), "navi-speakers-"));
  const side = join(folder, "side.pcm");
  try {
    const samples = createReadStream(audio.path, { start: audio.dataOffset, end: audio.dataOffset + audio.dataBytes - 1 });
    if (audio.channels === 2) await pipeline(samples, oneChannel(channel), createWriteStream(side, { mode: 0o600 }));
    else await pipeline(samples, createWriteStream(side, { mode: 0o600 }));
    if ((await stat(side)).size < RATE * SAMPLE_BYTES) throw new Error("This call's audio is too short to separate.");

    const form = new FormData();
    form.set("model_id", MODEL);
    form.set("diarize", "true");
    form.set("timestamps_granularity", "word");
    form.set("tag_audio_events", "false");
    form.set("file_format", "pcm_s16le_16");
    form.set("file", await openAsBlob(side), "call.pcm");

    const timeout = AbortSignal.timeout(REQUEST_MS);
    const response = await fetch(`${options.baseUrl ?? SPEECH_SERVICE}/v1/speech-to-text`, {
      method: "POST",
      headers: { "xi-api-key": apiKey },
      body: form,
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new Error("ElevenLabs did not accept the key. Check it in the Navi plugin settings.");
      if (response.status === 429) throw new Error("ElevenLabs is busy or the plan's limit is reached. Try again later.");
      throw new Error(`ElevenLabs could not process this call (error ${response.status}).`);
    }
    const reply = (await response.json()) as { words?: ServiceWord[] };
    if (!Array.isArray(reply.words)) throw new Error("ElevenLabs returned an answer Navi could not read.");
    return reply.words
      .filter((word) => (word.type ?? "word") === "word" && typeof word.start === "number" && typeof word.end === "number" && word.speaker_id)
      .map((word) => ({
        startMs: Math.round((word.start as number) * 1000),
        endMs: Math.round((word.end as number) * 1000),
        speaker: String(word.speaker_id),
      }));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
