// Run with: node --test lib/navi-speaker-map.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateCostUsd, mapSpeakers, namedLabels, sideFor } from "./navi-speaker-map.ts";

const line = (lineIndex, atMs, who, text = "a line that is long enough to be a sample") => ({ lineIndex, atMs, who, text });
const word = (startMs, endMs, speaker) => ({ startMs, endMs, speaker });

test("a call heard only through the microphone is separated on every line", () => {
  assert.equal(sideFor([line(0, 0, "you"), line(1, 4000, "you")]), "all");
  assert.equal(sideFor([line(0, 0, "you"), line(1, 4000, "them")]), "them");
});

test("each line takes the voice that speaks for longest inside it", () => {
  const lines = [line(0, 0, "you"), line(1, 5000, "you"), line(2, 10000, "you")];
  const words = [word(0, 4000, "speaker_0"), word(4200, 4900, "speaker_1"), word(5000, 9000, "speaker_1"), word(10000, 12000, "speaker_0")];
  const map = mapSpeakers(lines, words, "all");
  assert.deepEqual(map.assignments, [
    { lineIndex: 0, speaker: "speaker_0" },
    { lineIndex: 1, speaker: "speaker_1" },
    { lineIndex: 2, speaker: "speaker_0" },
  ]);
  assert.deepEqual(map.speakers.map((s) => [s.id, s.label, s.lines]), [["speaker_0", "Speaker 1", 2], ["speaker_1", "Speaker 2", 1]]);
});

test("on a call on this computer only the other side is separated", () => {
  const lines = [line(0, 0, "you"), line(1, 5000, "them"), line(2, 10000, "them")];
  const words = [word(0, 4000, "speaker_0"), word(5000, 9000, "speaker_0"), word(10000, 14000, "speaker_1")];
  const map = mapSpeakers(lines, words, "them");
  assert.deepEqual(map.assignments.map((a) => a.lineIndex), [1, 2]);
  assert.deepEqual(map.speakers.map((s) => s.label), ["Speaker 1", "Speaker 2"]);
});

test("your own lines never cut the other side's lines short", () => {
  // Both sides talk at once: a "you" line starts in the same second as a "them" line.
  const lines = [line(0, 56000, "them"), line(1, 56000, "you"), line(2, 57000, "you"), line(3, 63000, "them")];
  const words = [word(56100, 58900, "speaker_0"), word(63000, 64000, "speaker_1")];
  const map = mapSpeakers(lines, words, "them");
  assert.deepEqual(map.assignments, [
    { lineIndex: 0, speaker: "speaker_0" },
    { lineIndex: 3, speaker: "speaker_1" },
  ]);
});

test("a line with no words heard stays unlabelled", () => {
  const map = mapSpeakers([line(0, 0, "you"), line(1, 60000, "you")], [word(100, 900, "speaker_0")], "all");
  assert.deepEqual(map.assignments, [{ lineIndex: 0, speaker: "speaker_0" }]);
});

test("lines out of order and gaps in the stored index still match by time", () => {
  const map = mapSpeakers([line(7, 5000, "you"), line(3, 0, "you")], [word(0, 3000, "a"), word(5000, 8000, "b")], "all");
  assert.deepEqual(map.assignments, [{ lineIndex: 3, speaker: "a" }, { lineIndex: 7, speaker: "b" }]);
});

test("samples are short and skip one-word lines", () => {
  const long = "x".repeat(200);
  const map = mapSpeakers([line(0, 0, "you", "Yes."), line(1, 2000, "you", long), line(2, 4000, "you"), line(3, 6000, "you")],
    [word(0, 7000, "a")], "all");
  assert.equal(map.speakers[0].samples.length, 2);
  assert.ok(map.speakers[0].samples[0].length <= 91);
});

test("typed names replace the labels, and an unnamed voice keeps its label", () => {
  const map = mapSpeakers([line(0, 0, "you"), line(1, 5000, "you")], [word(0, 4000, "a"), word(5000, 9000, "b")], "all");
  assert.deepEqual(namedLabels(map, { a: "  Alex Example " }), [
    { lineIndex: 0, name: "Alex Example" },
    { lineIndex: 1, name: "Speaker 2" },
  ]);
});

test("cost estimate uses the hourly rate and never shows zero", () => {
  assert.equal(estimateCostUsd(3600), 0.22);
  assert.equal(estimateCostUsd(35 * 60), 0.13);
  assert.equal(estimateCostUsd(5), 0.01);
});
