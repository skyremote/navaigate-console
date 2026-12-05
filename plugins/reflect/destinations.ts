// Where Reflect's save buttons write, resolved from three layers (highest first):
// the plugin's own bb settings, then the `plugins.reflect` section of the shared
// NavAIgate Console profile (see profile/README.md), then the community defaults.
// Pure: no node or SDK imports, so tests and the server share it.
import { z } from "zod";

/** The `plugins.reflect` section a Console profile may carry. Every key is optional. */
export const reflectProfileSchema = z
  .object({
    voiceProfilePath: z.string().max(500),
    voiceSection: z.string().max(200),
    claudeMdPath: z.string().max(500),
    brainCommand: z.string().max(1000),
    brainAfterCommand: z.string().max(1000),
  })
  .partial();
export type ReflectProfile = z.infer<typeof reflectProfileSchema>;

export interface DestinationSettings {
  voiceProfilePath: string;
  voiceSection: string;
  claudeMdPath: string;
  brainCommand: string;
  brainAfterCommand: string;
}

export interface Destinations extends DestinationSettings {
  /** Which layer each value came from, for `bb reflect paths`. */
  from: Record<keyof DestinationSettings, "setting" | "profile" | "default">;
}

export const COMMUNITY_DESTINATIONS: DestinationSettings = {
  voiceProfilePath: "",
  voiceSection: "Rules from corrections",
  claudeMdPath: "~/.claude/CLAUDE.md",
  brainCommand: "",
  brainAfterCommand: "",
};

/** The word that switches a destination off even when the profile or default would set one. */
export const OFF = "off";

/** A profile section that does not validate is ignored as a whole, never half-applied. */
export function readReflectProfile(section: unknown): ReflectProfile {
  const parsed = reflectProfileSchema.safeParse(section ?? {});
  return parsed.success ? parsed.data : {};
}

export function resolveDestinations(settings: DestinationSettings, profile: ReflectProfile): Destinations {
  const out = { ...COMMUNITY_DESTINATIONS } as DestinationSettings;
  const from = {} as Destinations["from"];
  for (const key of Object.keys(COMMUNITY_DESTINATIONS) as (keyof DestinationSettings)[]) {
    const own = (settings[key] ?? "").trim();
    const shared = (profile[key] ?? "").trim();
    if (own) {
      out[key] = own.toLowerCase() === OFF ? "" : own;
      from[key] = "setting";
    } else if (shared) {
      out[key] = shared.toLowerCase() === OFF ? "" : shared;
      from[key] = "profile";
    } else {
      from[key] = "default";
    }
  }
  return { ...out, from };
}
