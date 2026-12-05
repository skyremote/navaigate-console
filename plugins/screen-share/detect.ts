// Pure detectors for screen-share mode. Each returns character ranges in a
// plain string; the masker turns those ranges into painted highlights.
import { FIRST_NAMES, AMBIGUOUS_FIRST_NAMES, NAME_STOPWORDS } from "./names";

export type MatchKind =
  | "email"
  | "phone"
  | "amount"
  | "iban"
  | "vat"
  | "name"
  | "company"
  | "secret"
  | "id"
  | "card"
  | "network"
  | "address"
  | "percent";
export interface Match {
  start: number;
  end: number;
  kind: MatchKind;
}

export interface DetectOptions {
  /** Extra people to always hide (full names or single first names). */
  knownNames: readonly string[];
  /** Company names; hidden only when maskCompanies is true, and never mistaken for people. */
  companies: readonly string[];
  maskCompanies: boolean;
  /** Hide any pair of capitalised words that is not a known product or UI term. */
  aggressiveNames: boolean;
  /** Hide percentages (equity splits, commission, margins, discounts). */
  maskPercentages?: boolean;
}

export const DEFAULT_KNOWN_NAMES: string[] = [];
export const DEFAULT_COMPANIES: string[] = [];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

// +44 7700 900123, +1 415 555 0132, +49 30 5550 1923, 07700 900123,
// (415) 555-0132, 0151 1234567, +44 (0)20 7946 0958
const PHONE =
  /(?:\+\d{1,3}[\s.-]?(?:\(0\)[\s.-]?)?\(?\d{1,5}\)?(?:[\s.-]?\d{2,5}){1,4}|\(\d{3}\)\s?\d{3}[\s.-]\d{4}|\b0\d{2,5}(?:[\s.-]?\d{2,8}){1,3})(?![\d])/g;

// $48,000  £1.2m  €700  $1.6  USD 5k  700 EUR  48.000 €  $22,750.50
const SYMBOL_AMOUNT = /[$£€¥]\s?\d[\d,.\s]*\d(?:\s?(?:k|m|bn|K|M|BN)\b)?|[$£€¥]\s?\d(?:\s?(?:k|m|bn|K|M)\b)?/g;
const CODE_AMOUNT =
  /\b(?:USD|EUR|GBP|CHF|US\$)\s?\d[\d,.]*(?:\s?(?:k|m|bn|K|M)\b)?|\b\d[\d,.]*\s?(?:k|m|bn|K|M)?\s?(?:USD|EUR|GBP|CHF|euros?|pounds?|dollars?)\b|\b\d[\d,.]*\s?(?:€|£)/g;

// DE89 3704 0044 0532 0130 00, GB29NWBK60161331926819
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g;
// DE123456789, GB123456789, Steuernummer 123/456/78901
const VAT = /\b(?:DE\d{9}|GB\d{9}(?:\d{3})?|ATU\d{8}|FR[A-Z0-9]{2}\d{9}|NL\d{9}B\d{2}|ES[A-Z0-9]\d{7}[A-Z0-9]|IT\d{11})\b|\b\d{2,3}\/\d{3}\/\d{4,5}\b/g;

// API keys, tokens and private keys. Always hidden: a key on a shared screen is a
// key someone else now has.
const SECRET = new RegExp(
  [
    String.raw`\bsk-(?:ant-|proj-|or-v1-|svcacct-)?[A-Za-z0-9_-]{16,}`,
    String.raw`\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}`,
    String.raw`\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}`,
    String.raw`\bgithub_pat_[A-Za-z0-9_]{20,}`,
    String.raw`\bglpat-[A-Za-z0-9_-]{20,}`,
    String.raw`\b(?:AKIA|ASIA)[0-9A-Z]{16}\b`,
    String.raw`\bAIza[0-9A-Za-z_-]{35}`,
    String.raw`\bxox[abprs]-[A-Za-z0-9-]{10,}`,
    String.raw`\btskey-[A-Za-z0-9-]{20,}`,
    String.raw`\b(?:hf|pat|whsec|re|ntn|lin_api|pplx|gsk|fc|exa|r8)_[A-Za-z0-9]{20,}`,
    String.raw`\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}`,
    String.raw`\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*`,
    String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----`,
    String.raw`\b[a-z][a-z0-9+.-]*://[^\s:/@]+:[^\s:/@]{4,}@[^\s/]+`,
  ].join("|"),
  "g",
);
// key=value / key: value pairs; only the value is hidden.
const SECRET_VALUE =
  /(?<![A-Za-z0-9])(?:api[_-]?key|secret(?:[_-]?key)?|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|password|passwd|pwd|passphrase|private[_-]?key|app[_-]?key|account[_-]?key|PIN)\b["']?\s*[:=]\s*["']?([^\s"'`&,;<>]{6,})/gi;
// Environment-variable style: SUPABASE_SERVICE_ROLE_KEY=..., GITHUB_PAT=...
const ENV_SECRET = /\b[A-Z][A-Z0-9_]*(?:_KEY|_TOKEN|_SECRET|_PASSWORD|_PASS|_PAT|_PWD)\s*[:=]\s*["']?([^\s"'`]{6,})/g;
// Signed or authenticated URLs: hide the value of the sensitive query parameter.
const URL_SECRET =
  /[?&](?:token|key|api_key|apikey|sig|signature|access_token|id_token|code|auth|password|secret|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|Authorization)=([^&\s"'<>]{6,})/gi;

// Register and account identifiers, anchored on their label so bare numbers
// (timestamps, token counts, thread ids) stay readable. The label stays visible.
const LABELLED_ID = new RegExp(
  String.raw`\b(?:HRA|HRB|GnR|VR(?:\s?ID)?|[Vv]endor(?:\s+(?:no\.?|number|ID|id))?|[Ss]upplier(?:\s+(?:no\.?|number|ID|id))?|[Cc]ompany\s+(?:code|no\.?|number|reg(?:istration)?(?:\s+(?:no\.?|number))?)|[Cc]ustomer\s+(?:no\.?|number|ID|id)|[Aa]ccount\s+(?:no\.?|number)|[Pp]olicy\s+(?:no\.?|number)|[Cc]ontract\s+(?:no\.?|number)|PO(?:\s+(?:no\.?|number))?|[Pp]urchase\s+[Oo]rder|Kontonummer|Kundennummer|Vertragsnummer|Versicherungsnummer|Mandatsreferenz|Gläubiger-ID|Steuer-?ID|Steuer-?Nr\.?|St\.?-?Nr\.?|IdNr|UTR|NI\s+(?:no\.?|number)|NINO|SSN|EIN|TIN|Companies\s+House(?:\s+(?:no\.?|number))?|[Pp]assport(?:\s+(?:no\.?|number))?|[Ll]icen[cs]e\s+(?:no\.?|number|key))\b[\s:#.-]*((?:[A-Z]{1,3}[\s-]?)?\d[\d\s/.-]{2,18}\d[A-Z]?)`,
  "g",
);
// UK Companies House numbers written as "UK 16547776" (eight digits only, so "UK 2026" stays).
const UK_COMPANY = /\bUK\s?(\d{8}|[A-Z]{2}\d{6})\b/g;
const BIC = /\b(?:BIC|SWIFT)(?:\s?code)?[\s:]*([A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?)\b/g;
const SORT_CODE = /\b[Ss]ort\s?[Cc]ode[\s:]*(\d{2}[- ]?\d{2}[- ]?\d{2})\b/g;

// 4111 1111 1111 1111, 4111-1111-1111-1111, 4111111111111111 (Luhn-checked)
const CARD = /(?<![\d.])(?:\d{4}[ -]){3}\d{4}(?![\d])|(?<![\d.])(?:\d{4}[ -])\d{6}[ -]\d{5}(?![\d])|(?<![\d.])\d{15,16}(?![\d])/g;

// 192.168.0.10, 10.20.30.40, MAC addresses, .ts.net, .local, .lan and .internal host names.
const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?::\d{2,5})?(?![\d.]*\d)/g;
const MAC = /\b(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b/g;
const HOSTNAME = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:ts\.net|local|lan|internal)\b/g;

// Postal addresses: UK postcodes, German streets and "12345 City", English streets.
const UK_POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]?\s\d[A-Z]{2}\b/g;
const DE_STREET =
  /\b[A-ZÄÖÜ][a-zäöüß]+(?:-[A-ZÄÖÜa-zäöüß][a-zäöüß]+)*(?:straße|strasse|str\.|weg|gasse|allee|platz|ring|damm|ufer|chaussee)\s?\d{1,4}\s?[a-z]?\b/g;
const DE_POSTCODE_CITY = /(?<![\d.,])\d{5}\s+[A-ZÄÖÜ][a-zäöüß]+(?:[\s-](?:an|am|im|bei|[A-ZÄÖÜ][a-zäöüß]+))*(?:\s[A-ZÄÖÜ][a-zäöüß]+)?/g;
const EN_STREET =
  /\b\d{1,4}[A-Za-z]?,?\s+(?:[A-Z][a-z]+\s){1,3}(?:Street|St|Road|Rd|Lane|Ln|Avenue|Ave|Drive|Dr|Close|Way|Court|Ct|Place|Pl|Terrace|Crescent|Gardens|Square|Sq|Boulevard|Blvd|Grove|Mews|Row|Hill|Walk|Parade)\b\.?/g;

// 20%, 2.5 %, 30 per cent
const PERCENT = /(?<![\w.])\d{1,3}(?:[.,]\d+)?\s?(?:%|per\s?cent\b|Prozent\b)/g;

const CAP_WORD = "[A-Z][a-zà-ÿ'’-]+(?:-[A-Z][a-zà-ÿ'’]+)?";
const CAP_PAIR = new RegExp(`\\b${CAP_WORD}(?:\\s+(?:van|von|de|da|del|di|le|la|Mc|Mac|O')?\\s?${CAP_WORD}){1,2}\\b`, "g");
const SINGLE_CAP = new RegExp(`\\b${CAP_WORD}\\b`, "g");

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function digitsIn(s: string): number {
  return (s.match(/\d/g) ?? []).length;
}

function pushAll(out: Match[], text: string, re: RegExp, kind: MatchKind, accept?: (m: string) => boolean) {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const value = m[0].replace(/[\s,.]+$/, "");
    if (value.length === 0) {
      if (re.lastIndex === m.index) re.lastIndex++;
      continue;
    }
    if (!accept || accept(value)) out.push({ start: m.index, end: m.index + value.length, kind });
    if (re.lastIndex === m.index) re.lastIndex++;
  }
}

function listMatcher(list: readonly string[]): RegExp | null {
  const items = list.map((s) => s.trim()).filter((s) => s.length > 1);
  if (items.length === 0) return null;
  items.sort((a, b) => b.length - a.length);
  return new RegExp(`(?<![A-Za-z])(?:${items.map(escapeRegExp).join("|")})(?![A-Za-z])`, "g");
}

const matcherCache = new Map<string, RegExp | null>();
function cachedListMatcher(list: readonly string[]): RegExp | null {
  const key = list.join("\u0000");
  if (!matcherCache.has(key)) {
    if (matcherCache.size > 20) matcherCache.clear();
    matcherCache.set(key, listMatcher(list));
  }
  return matcherCache.get(key) ?? null;
}

/** Push only capture group 1 of each match (the value after a visible label). */
function pushGroup(out: Match[], text: string, re: RegExp, kind: MatchKind, accept?: (v: string) => boolean) {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const g = m[1];
    if (g) {
      const value = g.replace(/[\s,.\-/]+$/, "");
      const start = m.index + m[0].lastIndexOf(g);
      if (value.length > 0 && (!accept || accept(value))) out.push({ start, end: start + value.length, kind });
    }
    if (re.lastIndex === m.index) re.lastIndex++;
  }
}

/** Luhn checksum, so 16-digit ids that are not card numbers mostly stay readable. */
export function luhn(digits: string): boolean {
  const d = digits.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

/** Find every sensitive span in `text`, merged and sorted, never overlapping. */
export function detect(text: string, options: DetectOptions): Match[] {
  if (text.length < 2 || !/[A-Za-z0-9$£€¥@]/.test(text)) return [];
  const raw: Match[] = [];
  pushAll(raw, text, SECRET, "secret");
  pushGroup(raw, text, SECRET_VALUE, "secret");
  pushGroup(raw, text, ENV_SECRET, "secret");
  pushGroup(raw, text, URL_SECRET, "secret");
  pushAll(raw, text, EMAIL, "email");
  pushGroup(raw, text, LABELLED_ID, "id", (v) => digitsIn(v) >= 3);
  pushGroup(raw, text, UK_COMPANY, "id");
  pushGroup(raw, text, BIC, "id");
  pushGroup(raw, text, SORT_CODE, "id");
  pushAll(raw, text, CARD, "card", (v) => luhn(v));
  pushAll(raw, text, IPV4, "network", (v) => !/^(?:0\.|127\.0\.0\.1|255\.)/.test(v));
  pushAll(raw, text, MAC, "network", (v) => /[A-Fa-f]/.test(v) || /[:-]/.test(v));
  pushAll(raw, text, HOSTNAME, "network");
  pushAll(raw, text, UK_POSTCODE, "address");
  pushAll(raw, text, DE_STREET, "address");
  pushAll(raw, text, DE_POSTCODE_CITY, "address", (v) => {
    const word = v.replace(/^\d{5}\s+/, "").split(/[\s-]/)[0] ?? "";
    return !NAME_STOPWORDS.has(word);
  });
  pushAll(raw, text, EN_STREET, "address");
  if (options.maskPercentages) pushAll(raw, text, PERCENT, "percent");
  pushAll(raw, text, IBAN, "iban", (v) => /\d{6,}/.test(v.replace(/\s/g, "")) && digitsIn(v) >= 10);
  pushAll(raw, text, VAT, "vat");
  pushAll(raw, text, PHONE, "phone", (v) => {
    const d = digitsIn(v);
    if (d < 9 || d > 15) return false;
    // Avoid ISO dates (2026-10-22), times and version strings.
    if (/^\d{4}-\d{2}-\d{2}/.test(v) || /\d\.\d+\.\d/.test(v)) return false;
    return v.startsWith("+") || v.startsWith("(") || v.startsWith("0");
  });
  pushAll(raw, text, SYMBOL_AMOUNT, "amount");
  pushAll(raw, text, CODE_AMOUNT, "amount", (v) => /\d/.test(v));

  const companyRe = cachedListMatcher(options.companies);
  const companySpans: Match[] = [];
  if (companyRe) pushAll(companySpans, text, companyRe, "company");
  if (options.maskCompanies) raw.push(...companySpans);
  const insideCompany = (start: number, end: number) =>
    companySpans.some((c) => start < c.end && end > c.start);

  const knownRe = cachedListMatcher(options.knownNames);
  if (knownRe) pushAll(raw, text, knownRe, "name");

  // First Last (and First Middle Last) where the first word is a known first name,
  // or any capitalised pair in aggressive mode.
  CAP_PAIR.lastIndex = 0;
  for (let m = CAP_PAIR.exec(text); m; m = CAP_PAIR.exec(text)) {
    const words = m[0].split(/\s+/).filter((w) => /^[A-Z]/.test(w));
    let start = m.index;
    let value = m[0];
    // Drop leading stopwords ("Call Maya Lopez" -> "Maya Lopez").
    while (words.length > 0 && NAME_STOPWORDS.has(words[0]!) && !FIRST_NAMES.has(words[0]!)) {
      const w = words.shift()!;
      const idx = value.indexOf(w) + w.length;
      const rest = value.slice(idx).replace(/^\s+/, "");
      start += value.length - rest.length;
      value = rest;
    }
    if (words.length >= 2) {
      const lead = words[0]!;
      const allStop = words.every((w) => NAME_STOPWORDS.has(w));
      const isPerson = FIRST_NAMES.has(lead) || (options.aggressiveNames && !allStop && !words.some((w) => NAME_STOPWORDS.has(w)));
      if (isPerson && !insideCompany(start, start + value.length)) {
        raw.push({ start, end: start + value.length, kind: "name" });
      }
    }
  }

  // Standalone first names ("ask Priya"), skipping words that are also ordinary words.
  SINGLE_CAP.lastIndex = 0;
  for (let m = SINGLE_CAP.exec(text); m; m = SINGLE_CAP.exec(text)) {
    const w = m[0].replace(/['’]s$/, "");
    if (FIRST_NAMES.has(w) && !AMBIGUOUS_FIRST_NAMES.has(w) && !insideCompany(m.index, m.index + w.length)) {
      raw.push({ start: m.index, end: m.index + w.length, kind: "name" });
    }
  }

  return mergeMatches(raw);
}

/** Sort and merge overlapping ranges; the earliest-starting, then longest, wins its kind. */
export function mergeMatches(matches: Match[]): Match[] {
  const sorted = [...matches].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Match[] = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (last && m.start < last.end) {
      if (m.end > last.end) last.end = m.end;
      continue;
    }
    out.push({ ...m });
  }
  return out;
}

export function parseList(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 1 && s.length < 80)
    .slice(0, 500);
}
