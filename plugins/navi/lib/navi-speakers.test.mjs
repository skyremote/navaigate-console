// Run with: node --test lib/navi-speakers.test.mjs
// A stand-in for the speech service answers on this computer, and the audio is
// made up here, so the test sends nothing anywhere and reads no real call.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { callAudio, callAudioPath, separateSpeakers } from "./navi-speakers.ts";

const RATE = 16000;

/** Two seconds of two-channel audio: channel 0 holds the value 100, channel 1 holds 200. */
function wav(channels, seconds = 2) {
  const frames = RATE * seconds;
  const data = Buffer.alloc(frames * channels * 2);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) data.writeInt16LE(100 * (channel + 1), (frame * channels + channel) * 2);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0, "latin1");
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36, "latin1");
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

let folder;
let db;
let server;
let baseUrl;
let received;
let reply;

before(async () => {
  folder = mkdtempSync(join(tmpdir(), "navi-speakers-test-"));
  mkdirSync(join(folder, "call-audio"));
  db = join(folder, "navi.db");
  writeFileSync(callAudioPath(db, "two"), wav(2));
  writeFileSync(callAudioPath(db, "one"), wav(1));
  writeFileSync(callAudioPath(db, "odd"), "not audio at all, just some text that is long enough to read");
  server = createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received = { key: request.headers["xi-api-key"], path: request.url, body: Buffer.concat(chunks) };
      response.writeHead(reply.status, { "content-type": "application/json" });
      response.end(JSON.stringify(reply.body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(folder, { recursive: true, force: true });
});

test("finds the kept audio and reads its length", async () => {
  const audio = await callAudio(db, "two");
  assert.equal(audio.channels, 2);
  assert.equal(audio.seconds, 2);
  assert.equal(audio.dataBytes, RATE * 2 * 2 * 2);
});

test("a call with no kept audio, or a file that is not a recording, gives nothing", async () => {
  assert.equal(await callAudio(db, "missing"), null);
  assert.equal(await callAudio(db, "odd"), null);
});

test("sends only the chosen side of the call, with the key, and reads who spoke", async () => {
  reply = {
    status: 200,
    body: {
      words: [
        { text: "Hello", start: 0.1, end: 0.5, type: "word", speaker_id: "speaker_0" },
        { text: " ", start: 0.5, end: 0.6, type: "spacing", speaker_id: "speaker_0" },
        { text: "there", start: 0.6, end: 1.0, type: "word", speaker_id: "speaker_1" },
        { text: "(laughs)", start: 1.0, end: 1.2, type: "audio_event" },
      ],
    },
  };
  const words = await separateSpeakers(await callAudio(db, "two"), 1, "test-key", { baseUrl });
  assert.deepEqual(words, [
    { startMs: 100, endMs: 500, speaker: "speaker_0" },
    { startMs: 600, endMs: 1000, speaker: "speaker_1" },
  ]);
  assert.equal(received.key, "test-key");
  assert.equal(received.path, "/v1/speech-to-text");
  const body = received.body.toString("latin1");
  for (const part of ['name="diarize"\r\n\r\ntrue', 'name="model_id"\r\n\r\nscribe_v2', 'name="file_format"\r\n\r\npcm_s16le_16']) {
    assert.ok(body.includes(part), part);
  }
  // Channel 1 holds the value 200 (c8 00); channel 0's 100 (64 00) must not be sent.
  const sent = received.body.subarray(received.body.indexOf(Buffer.from("\r\n\r\n", "latin1"), received.body.indexOf("call.pcm")) + 4);
  assert.equal(sent.readInt16LE(0), 200);
  assert.equal(sent.readInt16LE(2), 200);
  assert.ok(received.body.length < RATE * 2 * 2 + 2000, "one channel only");
});

test("a one-channel recording is sent as it is", async () => {
  reply = { status: 200, body: { words: [] } };
  assert.deepEqual(await separateSpeakers(await callAudio(db, "one"), 0, "test-key", { baseUrl }), []);
  assert.ok(received.body.length > RATE * 2 * 2 - 100);
});

test("a rejected key and a busy service give plain messages", async () => {
  reply = { status: 401, body: { detail: "nope" } };
  await assert.rejects(separateSpeakers(await callAudio(db, "two"), 0, "bad", { baseUrl }), /did not accept the key/);
  reply = { status: 429, body: {} };
  await assert.rejects(separateSpeakers(await callAudio(db, "two"), 0, "k", { baseUrl }), /busy or the plan/);
});

test("the temporary copy of the audio is removed afterwards", async () => {
  reply = { status: 500, body: {} };
  await assert.rejects(separateSpeakers(await callAudio(db, "two"), 0, "k", { baseUrl }));
  assert.deepEqual(readdirSync(tmpdir()).filter((name) => name.startsWith("navi-speakers-") && !name.startsWith("navi-speakers-test-")), []);
});
