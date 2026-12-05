// The marks the page draws. A source is a kind (email, calendar, meeting notes, chat, community,
// tasks), not a product: each user reads whichever tools they have. A source the brief names by
// its service (Gmail, Google Calendar, Granola, WhatsApp, Skool, ClickUp) shows that service's
// own logo, embedded in logos-data.ts; any other shows a plain line glyph for its kind. The
// NavAIgate ribbon-N, from navaigate.dev's favicon, marks the page itself.
import type { CSSProperties } from "react";
import { FAVICONS } from "./logos-data";

/** The six kinds of source. The keys are the record kinds the readers use, kept for saved briefs. */
export type SourceKey = "email" | "calendar" | "meeting" | "whatsapp" | "skool" | "clickup";
export const SOURCES: ReadonlyArray<{ key: SourceKey; label: string }> = [
  { key: "email", label: "Email" },
  { key: "calendar", label: "Calendar" },
  { key: "meeting", label: "Meeting notes" },
  { key: "whatsapp", label: "Chat" },
  { key: "skool", label: "Community" },
  { key: "clickup", label: "Tasks" },
];

/** The kind of source a brief's own wording names: "Meeting notes", "Outlook", "Slack", "Tasks". Null when it names none. */
export function sourceKey(name: string | null | undefined): SourceKey | null {
  const n = (name ?? "").toLowerCase();
  if (/mail|inbox|outlook/.test(n)) return "email";
  if (n.includes("calendar")) return "calendar";
  if (/meeting|granola|call|transcript|fireflies|otter/.test(n)) return "meeting";
  if (/community|skool|circle|forum|discord/.test(n)) return "skool";
  if (/whatsapp|slack|teams|telegram|signal|chat|message/.test(n)) return "whatsapp";
  if (/task|clickup|asana|linear|todoist|jira|trello|notion/.test(n)) return "clickup";
  return null;
}

/** The embedded logo for a service the text names, if it is one of the six this plugin carries. */
export function logoFor(name: string | null | undefined): keyof typeof FAVICONS | null {
  const n = (name ?? "").toLowerCase();
  if (/gmail|google mail/.test(n)) return "gmail";
  if (/google calendar/.test(n)) return "calendar";
  if (n.includes("granola")) return "granola";
  if (n.includes("whatsapp")) return "whatsapp";
  if (n.includes("skool")) return "skool";
  if (n.includes("clickup")) return "clickup";
  return null;
}

const GLYPHS: Record<SourceKey, string> = {
  email: "M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM3 7l9 6 9-6",
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM16 3v4M8 3v4M3 10h18",
  meeting: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM19 11a7 7 0 0 1-14 0M12 18v3",
  whatsapp: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z",
  skool: "M9 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM3 20a6 6 0 0 1 12 0M16 4.5a3 3 0 0 1 0 6M21 20a6 6 0 0 0-4-5.6",
  clickup: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 12l3 3 5-6",
};

/** A source's mark: the service's own logo when `name` names one, else the plain glyph for its kind. */
export function SourceLogo({ source, name, size = 16, className }: { source: SourceKey | null; name?: string | null; size?: number; className?: string }) {
  const logo = logoFor(name);
  if (logo) return <img src={FAVICONS[logo]} alt="" aria-hidden width={size} height={size} draggable={false} className={className} style={{ width: size, height: size, borderRadius: Math.max(3, size * 0.22), flex: "none", objectFit: "contain" }} />;
  if (!source) return <NavMark size={size} className={className} />;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={className} style={{ flex: "none", color: "var(--muted-foreground)" }} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={GLYPHS[source]} />
    </svg>
  );
}

const N_PATH = "M121.64 0.5C75.04 5.8 35.24 33.8 14.04 76C-1.26 106.7 -4.26 143.2 6.04 175.9C9.34 186.7 17.34 203 21.64 208C23.54 210.3 34.44 225.1 45.84 241C60.54 261.5 66.34 270.5 66.04 272C65.64 274 24.04 336.2 18.44 343.2C11.44 351.9 3.64 373.2 1.24 389.7C-0.46 401.7 -0.26 421.4 1.74 431.5C16.64 510.2 100.24 555.8 171.94 524.4C191.34 515.9 207.24 503 218.84 486.5C222.14 481.8 230.24 470.6 236.84 461.5C243.54 452.4 252.04 440.7 255.84 435.5C266.74 420.4 269.64 416.5 275.64 408.4C278.74 404.3 281.34 400.3 281.34 399.7C281.34 398.2 285.74 398.2 209.34 398.5C155.34 398.7 143.54 398.5 142.64 397.3C140.94 395.3 140.54 161.8 142.14 158.8C143.84 155.7 146.44 154.5 151.44 154.5C155.34 154.5 156.24 155 160.74 159.8C163.54 162.7 171.44 172.2 178.34 181C185.14 189.8 199.54 208.2 210.24 222C230.44 247.8 297.94 337.6 370.34 435.1C393.14 465.8 414.74 494 418.34 497.8C438.04 518.7 464.54 530.9 492.84 532.2C528.54 533.9 559.94 521.9 584.34 497.5C611.74 469.9 625.74 430.8 621.44 393.6C618.64 369.7 612.14 353.6 598.14 335.5C576.44 307.4 551.34 274.1 551.34 273.4C551.34 272.9 556.84 264.8 563.64 255.3C606.24 195.5 609.94 189.4 616.24 170.5C631.54 123.9 617.94 70 582.24 36C555.14 10.3 521.14 -1.4 481.94 1.6C444.14 4.4 412.74 21.3 388.34 52C374.44 69.6 363.04 96.1 360.74 116.6L360.04 122.5L418.44 122.7L476.84 123L476.84 232L476.84 341L475.14 341.3C474.14 341.5 472.14 340.4 470.74 338.8C468.24 336.2 415.54 270.3 348.24 185.9C318.94 149.2 309.74 137.7 279.94 101C243.04 55.4 227.34 36.8 222.24 32.4C203.04 16.1 183.54 6.5 160.54 2.1C150.44 0.2 131.14 -0.6 121.64 0.5Z";

export function NavMark({ size = 20, className, style }: { size?: number; className?: string; style?: CSSProperties }) {
  return (
    <svg viewBox="0 0 700 700" width={size} height={size} className={className} style={{ flex: "none", ...style }} aria-hidden>
      <g transform="translate(38.775 82.795)">
        <path fill="currentColor" fillRule="evenodd" d={N_PATH} />
      </g>
    </svg>
  );
}
