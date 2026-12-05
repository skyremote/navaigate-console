import { describe, expect, it } from "vitest";
import { cleanName, correspondentsSql, distinctiveParts, tidyNames } from "../mailnames";
import { detect, DEFAULT_COMPANIES } from "../detect";

describe("cleanName", () => {
  it.each([
    ["Maya Lopez", "Maya Lopez"],
    ["Alex Doe (Acme)", "Alex Doe"],
    ["Priya Exampleton via Docusign", "Priya Exampleton"],
    ["Doe Alex, DEPT-01", "Doe Alex"],
    ["Im Auftrag von Karin Musterfrau", "Karin Musterfrau"],
    ['"Sam O\'Example"', "Sam O'Example"],
    ["Vera van Example", "Vera van Example"],
    ["Min-Ho Sample", "Min-Ho Sample"],
  ])("keeps %s", (raw, want) => {
    expect(cleanName(raw)).toBe(want);
  });
  it.each([
    "ClickUp Support",
    "Mail Delivery Subsystem",
    "Notion for Startups Team",
    "AP inquiry germany",
    "IHK für München und Oberbayern",
    "Reminder",
    "Melanie",
    "The Diary",
    "Unknown Organizer",
    "alex.doe@example.de",
    "Doe Alex 303",
    "Google Cloud Startup Support",
  ])("drops %s", (raw) => {
    expect(cleanName(raw)).toBeNull();
  });
});

describe("tidyNames", () => {
  it("dedupes, excludes and sorts", () => {
    expect(tidyNames(["Zoe Hart", "zoe hart", "Sam Owner", "Amy Jane Example", "Support Team"], ["Sam Owner"])).toEqual([
      "Amy Jane Example",
      "Zoe Hart",
    ]);
  });
});

describe("distinctiveParts", () => {
  const words = new Set(["best", "hill", "price", "smith", "well", "burn"]);
  it("keeps rare first names and surnames, drops English words, plurals and short parts", () => {
    expect(distinctiveParts(["Josh Hill", "Markus Best", "Hope Smith", "Ashley Price", "Amanda Burns", "Lucia Wells", "Priya Exampleton", "Tom Yu"], words)).toEqual([
      "Amanda",
      "Ashley",
      "Exampleton",
      "Lucia",
      "Markus",
      "Priya",
    ]);
  });
});

describe("correspondentsSql", () => {
  it("escapes addresses and only reads", () => {
    const sql = correspondentsSql(["o'neil@example.com"]);
    expect(sql).toContain("'o''neil@example.com'");
    expect(sql).not.toMatch(/\b(?:insert|update|delete|drop|attach)\b/i);
  });
});

describe("learned names feed the masker", () => {
  it("hides a correspondent's full name and a distinctive surname", () => {
    const text = "Priya Exampleton signed; ask Exampleton again";
    const ms = detect(text, { knownNames: ["Priya Exampleton", "Exampleton"], companies: DEFAULT_COMPANIES, maskCompanies: false, aggressiveNames: false });
    expect(ms.map((m) => text.slice(m.start, m.end))).toEqual(["Priya Exampleton", "Exampleton"]);
  });
});
