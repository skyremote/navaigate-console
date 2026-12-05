import { describe, expect, it } from "vitest";
import { candidatePaths, classify, ellipsisSuffix, isBundle, joinPath, mirrorsOf, parseMirrors, rootFolders } from "../lib/paths";

const HOME = "/Users/me";
const mirrors = parseMirrors("~/Local = ~/Share", HOME);

describe("classify", () => {
  it("accepts absolute, home and relative paths", () => {
    expect(classify("/Users/me/Share/Clients/")?.kind).toBe("absolute");
    expect(classify("~/Documents/GitHub/my-app")?.kind).toBe("home");
    expect(classify("Source/Acme_AI_Workshop_Opportunities_2026-10-19.pptx")?.kind).toBe("relative");
    expect(classify("Email_to_Acme_Proposal_v3.md")?.kind).toBe("relative");
    expect(classify("00_Invoices & Receipts (Accountant)/2026")?.kind).toBe("relative");
  });
  it("rejects commands, bare extensions, URLs and globs", () => {
    for (const t of [".docx", ".html", "bb plugin list", "npm ci --include=dev", "https://example.com/a.md", "*.md", "$HOME/x", "/", "//net/share", "v3"]) {
      expect(classify(t), t).toBeNull();
    }
  });
});

describe("resolution", () => {
  it("tries earlier folders newest first, then the workspace, each with its mirror", () => {
    const got = candidatePaths("Source/deck.pptx", ["/a/", "/Users/me/Local/x"], "/Users/me/Local", mirrors, HOME);
    expect(got).toEqual([
      "/Users/me/Local/x/Source/deck.pptx",
      "/Users/me/Share/x/Source/deck.pptx",
      "/a/Source/deck.pptx",
      "/Users/me/Local/Source/deck.pptx",
      "/Users/me/Share/Source/deck.pptx",
    ]);
  });
  it("expands ~ and maps mirrors both ways", () => {
    expect(candidatePaths("~/Share/a.md", [], null, mirrors, HOME)).toEqual(["/Users/me/Share/a.md", "/Users/me/Local/a.md"]);
    expect(mirrorsOf("/Users/me/Localx/a", mirrors)).toEqual([]);
  });
  it("does not climb above root and spots bundles", () => {
    expect(joinPath("/a/b", "../../../etc")).toBe("/etc");
    expect(isBundle("/Applications/bb.app")).toBe(true);
    expect(isBundle("/Users/me/Share")).toBe(false);
  });
});

describe("names written while working in the local copy", () => {
  it("takes a relative folder named earlier from the workspace and its mirror", () => {
    const got = candidatePaths("v4-2_desk.png", ["Clients/Drafts/"], "/Users/me/Local", mirrors, HOME);
    expect(got.slice(0, 2)).toEqual([
      "/Users/me/Local/Clients/Drafts/v4-2_desk.png",
      "/Users/me/Share/Clients/Drafts/v4-2_desk.png",
    ]);
  });
  it("tries the thread's own storage last", () => {
    const roots = rootFolders([], "/Users/me/Local", mirrors, HOME, ["/Users/me/.bb/thread-storage/thr_x/artifacts"]);
    expect(roots).toEqual(["/Users/me/Local", "/Users/me/Share", "/Users/me/.bb/thread-storage/thr_x/artifacts"]);
  });
  it("reads a shortened name as the end of a real one", () => {
    expect(ellipsisSuffix("..._thumbnail_16x9_v4-1_core.png")).toBe("_thumbnail_16x9_v4-1_core.png");
    expect(ellipsisSuffix("\u2026_core.png")).toBe("_core.png");
    expect(ellipsisSuffix("../x.png")).toBeNull();
    expect(ellipsisSuffix("plain.png")).toBeNull();
  });
});
