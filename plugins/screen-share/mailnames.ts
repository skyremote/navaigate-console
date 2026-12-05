// Learns the names of the people you actually correspond with from Apple
// Mail's local index, so screen-share mode hides them without anyone typing a
// list. Read-only: the index is opened with sqlite3 -readonly and never written.
import { execFile } from "node:child_process";
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FIRST_NAMES, NAME_STOPWORDS } from "./names";

/** No addresses by default: the mailbox owner is detected as the most-addressed recipient. */
export const DEFAULT_MY_ADDRESSES: string[] = [];

/** Words that mark a display name as a team, service or system rather than a person. */
const SERVICE_WORDS = new Set(
  `Support Team Teams Service Services Mail Mailer Delivery Subsystem Orders Order Inquiry Enquiry Enquiries Accounting Accounts Account Reminder Reminders
Notification Notifications Notify Admin Administrator Billing Invoice Invoices Sales Info Help Helpdesk Desk Customer Customers Startups Startup Cloud Mobile
Management Enterprise Test Testing Bot Robot Noreply No-reply Reply Newsletter Newsletters Community Office Gewerbeanmeldung Meine Poststelle Finanzamt IHK
Notar Gericht Amtsgericht Registergericht Bank Payments Payment Receipts Receipt Security Alerts Alert Calendar Docusign DocuSign Stripe Notion ClickUp
ElevenLabs Google Microsoft Apple Amazon LinkedIn Skool Zoom Slack Calendly Gong Team's Updates Digest Daily Weekly News Marketing Partner Partners
Recruiting Careers Jobs HR Legal Compliance Operations Ops Finance Procurement Purchasing Vendor Supplier Onboarding Welcome Hello Contact Feedback
Auto Automated Automation System Systems Server Postmaster Mailer-Daemon Daemon Group Groups List Lists Members Member Club Events Event Webinar Store Shop
Organizer Organiser Unknown Diary Versicherungsmaklerin Maklerin Makler Steuerberater Steuerberaterin Kanzlei`.split(
    /\s+/,
  ),
);

const PARTICLES = new Set(["van", "von", "de", "da", "del", "della", "di", "du", "le", "la", "der", "den", "ter", "bin", "ibn", "al", "el", "dos", "das"]);

/**
 * Turn a raw Mail display name into a person's name, or null when it is a
 * service, a team, a bare address or a single word that is not a first name.
 */
export function cleanName(raw: string): string | null {
  let s = raw.normalize("NFC").trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
  s = s.replace(/^Im Auftrag von\s+/i, "").replace(/^On behalf of\s+/i, "");
  s = s.replace(/\s*\([^)]*\)\s*/g, " "); // "Alex Doe (Acme)"
  s = s.replace(/\s+(?:via|@|from|at)\s+.*$/i, ""); // "Sam K via Docusign", "Jordan @ ExampleCo"
  s = s.replace(/\s*[,|/–-]\s+.*$/, ""); // "Doe Alex, DEPT-01"
  s = s.replace(/\s+/g, " ").trim();
  if (!s || s.includes("@") || /\d/.test(s) || s.length > 60) return null;
  const words = s.split(" ");
  if (words.length < 2 || words.length > 5) return null;
  for (const w of words) {
    if (PARTICLES.has(w)) continue;
    if (!/^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]*$/.test(w)) return null;
    if (SERVICE_WORDS.has(w)) return null;
    if (/^[A-Z]{2,}$/.test(w) && w.length > 3) return null; // "IHK", "ACME CORP"
  }
  if (/^(?:The|A|An|Your|Our|My|Dear|Mr|Mrs|Ms|Dr)$/.test(words[0]!)) return null;
  const capitalised = words.filter((w) => !PARTICLES.has(w));
  if (capitalised.every((w) => NAME_STOPWORDS.has(w) && !FIRST_NAMES.has(w))) return null;
  return s;
}

/** Dedupe case-insensitively, drop names already covered, sort for a stable list. */
export function tidyNames(raw: readonly string[], exclude: readonly string[] = []): string[] {
  const skip = new Set(exclude.map((s) => s.toLowerCase()));
  const out = new Map<string, string>();
  for (const r of raw) {
    const n = cleanName(r);
    if (!n) continue;
    const k = n.toLowerCase();
    if (skip.has(k) || out.has(k)) continue;
    out.set(k, n);
  }
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}

let dictionary: Set<string> | null = null;
/** macOS ships an English word list; a name part found in it ("Best", "Hill") is too common to hide alone. */
function englishWords(): Set<string> {
  if (dictionary) return dictionary;
  try {
    dictionary = new Set(readFileSync("/usr/share/dict/words", "utf8").split("\n").map((w) => w.trim().toLowerCase()));
  } catch {
    dictionary = new Set();
  }
  return dictionary;
}

/**
 * First names and surnames distinctive enough to hide on their own ("ask
 * Priya", "Okafor approved"): five letters or more, not an English word, not
 * a product or interface word. Common words such as Best, Hill and Price stay.
 */
export function distinctiveParts(names: readonly string[], words: ReadonlySet<string> = englishWords()): string[] {
  const out = new Set<string>();
  for (const n of names) {
    for (const part of n.split(" ")) {
      if (part.length < 5 || PARTICLES.has(part) || /\./.test(part)) continue;
      if (NAME_STOPWORDS.has(part)) continue;
      const base = part.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      if (words.size === 0 || words.has(base) || words.has(part.toLowerCase())) continue;
      if (base.endsWith("s") && words.has(base.slice(0, -1))) continue; // "Wells", "Burns"
      out.add(part);
    }
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}

/** The newest Apple Mail "Envelope Index", or null when Mail has never been set up. */
export function findEnvelopeIndex(home = homedir()): string | null {
  const base = join(home, "Library", "Mail");
  if (!existsSync(base)) return null;
  const versions = readdirSync(base)
    .filter((d) => /^V\d+$/.test(d))
    .sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  for (const v of versions) {
    const p = join(base, v, "MailData", "Envelope Index");
    if (existsSync(p)) return p;
  }
  return null;
}

function sqlEscape(s: string): string {
  return s.replace(/'/g, "''");
}

/**
 * Everyone you have written to, plus everyone in a conversation you replied
 * in. Newsletters and notifications never qualify because you never write back.
 */
export function correspondentsSql(myAddresses: readonly string[]): string {
  const mine = myAddresses.map((a) => `'${sqlEscape(a.toLowerCase())}'`).join(",") || "''";
  return `
with owner as (
  select r.address id from recipients r group by r.address order by count(*) desc limit 1
),
me as (
  select ROWID id from addresses where lower(address) in (${mine})
  union select id from owner
),
convs as (
  select distinct conversation_id c from messages where sender in (select id from me) and conversation_id <> 0
),
people as (
  select r.address a from recipients r join messages m on m.ROWID = r.message where m.sender in (select id from me)
  union select m.sender from messages m where m.conversation_id in (select c from convs)
)
select distinct comment from addresses
where ROWID in (select a from people) and ROWID not in (select id from me) and comment <> '';`;
}

export interface MailNamesResult {
  /** Full names, e.g. "Alex Morgan". */
  names: string[];
  /** Distinctive single parts, e.g. "Morgan". */
  parts: string[];
  updatedAt: number;
  source: string;
  error?: string;
}

/** Read the correspondents' names. Never throws: an unreadable index returns an error string. */
export function harvestMailNames(myAddresses: readonly string[], exclude: readonly string[] = []): Promise<MailNamesResult> {
  const path = findEnvelopeIndex();
  if (!path) return Promise.resolve({ names: [], parts: [], updatedAt: Date.now(), source: "apple-mail", error: "Apple Mail is not set up on this Mac" });
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/sqlite3",
      ["-readonly", "-noheader", "-list", path, correspondentsSql(myAddresses)],
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ names: [], parts: [], updatedAt: Date.now(), source: "apple-mail", error: (stderr || err.message).trim().slice(0, 300) });
          return;
        }
        const raw = stdout.split("\n").filter(Boolean);
        const names = tidyNames(raw, exclude);
        resolve({ names, parts: distinctiveParts(names), updatedAt: Date.now(), source: "apple-mail" });
      },
    );
  });
}
