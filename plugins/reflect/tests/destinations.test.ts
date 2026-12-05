import { describe, expect, it } from "vitest";
import { COMMUNITY_DESTINATIONS, readReflectProfile, resolveDestinations, type DestinationSettings } from "../destinations";

const empty: DestinationSettings = { voiceProfilePath: "", voiceSection: "", claudeMdPath: "", brainCommand: "", brainAfterCommand: "" };

describe("resolveDestinations", () => {
  it("uses the community defaults when nothing is set", () => {
    const d = resolveDestinations(empty, {});
    expect(d.voiceProfilePath).toBe("");
    expect(d.voiceSection).toBe(COMMUNITY_DESTINATIONS.voiceSection);
    expect(d.claudeMdPath).toBe("~/.claude/CLAUDE.md");
    expect(d.brainCommand).toBe("");
    expect(d.from.claudeMdPath).toBe("default");
  });

  it("takes the Console profile when the setting is empty, and the setting over the profile", () => {
    const profile = readReflectProfile({ voiceProfilePath: "~/voice/PROFILE.md", brainCommand: "notes add {rule}", brainAfterCommand: "notes-sync now" });
    const d = resolveDestinations({ ...empty, brainCommand: "/opt/bin/notes add {rule}" }, profile);
    expect(d.voiceProfilePath).toBe("~/voice/PROFILE.md");
    expect(d.from.voiceProfilePath).toBe("profile");
    expect(d.brainCommand).toBe("/opt/bin/notes add {rule}");
    expect(d.from.brainCommand).toBe("setting");
    expect(d.brainAfterCommand).toBe("notes-sync now");
  });

  it("lets 'off' hide a destination the profile or default would set", () => {
    expect(resolveDestinations({ ...empty, claudeMdPath: "off" }, {}).claudeMdPath).toBe("");
    expect(resolveDestinations(empty, { claudeMdPath: "OFF" }).claudeMdPath).toBe("");
  });

  it("ignores a profile section that does not validate", () => {
    expect(readReflectProfile({ voiceProfilePath: 42 })).toEqual({});
    expect(readReflectProfile("nonsense")).toEqual({});
    expect(readReflectProfile(undefined)).toEqual({});
  });
});
