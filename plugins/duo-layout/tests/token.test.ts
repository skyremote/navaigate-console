import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ensureTokenFile, folderIsLoose, readTokenFile } from "../token.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "duo-token-"));

test("a missing token is created once, as 64 hex characters only the owner can read", () => {
  const file = path.join(tmp(), "nested", "phone.token");
  assert.equal(readTokenFile(file), null);
  assert.equal(ensureTokenFile(file), "created");
  const token = readTokenFile(file);
  assert.match(token ?? "", /^[0-9a-f]{64}$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0);
  // A second call keeps the same token.
  assert.equal(ensureTokenFile(file), "present");
  assert.equal(readTokenFile(file), token);
});

test("a file that holds no usable token is reported and never overwritten", () => {
  const file = path.join(tmp(), "phone.token");
  fs.writeFileSync(file, "short\n");
  assert.equal(readTokenFile(file), null);
  assert.equal(ensureTokenFile(file), "unusable");
  assert.equal(fs.readFileSync(file, "utf8"), "short\n");
});

test("two tokens are never the same", () => {
  const a = path.join(tmp(), "a.token");
  const b = path.join(tmp(), "b.token");
  ensureTokenFile(a);
  ensureTokenFile(b);
  assert.notEqual(readTokenFile(a), readTokenFile(b));
});

test("a link that points nowhere is in the way, and is left alone", () => {
  const file = path.join(tmp(), "phone.token");
  fs.symlinkSync(path.join(os.tmpdir(), "duo-token-nowhere"), file);
  assert.equal(ensureTokenFile(file), "unusable");
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
});

test("a folder others can write in is noticed", () => {
  const dir = tmp();
  fs.chmodSync(dir, 0o700);
  assert.equal(folderIsLoose(path.join(dir, "phone.token")), false);
  fs.chmodSync(dir, 0o777);
  assert.equal(folderIsLoose(path.join(dir, "phone.token")), true);
});
