import { describe, expect, it } from "vitest";
import { detect, DEFAULT_COMPANIES, DEFAULT_KNOWN_NAMES, type DetectOptions } from "../detect";
import { parseSlash } from "../server";

// The shipped defaults are empty; these stand in for what a user types into the settings.
const KNOWN = ["Ana Li Exampla", "Rafe", "Oskar Exampleski", "Tom Sampleton", "Okafor", "Lindqvist"];
const COMPANIES = ["Acme", "Globex Pizza Ltd", "Globex Pizza", "Initech USA"];
const opts: DetectOptions = { knownNames: KNOWN, companies: COMPANIES, maskCompanies: false, aggressiveNames: true };
const hidden = (text: string, o: DetectOptions = opts) => detect(text, o).map((m) => text.slice(m.start, m.end));
const kinds = (text: string, o: DetectOptions = opts) => detect(text, o).map((m) => m.kind);

describe("emails", () => {
  it("hides addresses", () => {
    expect(hidden("write to diana@northvale.example today")).toEqual(["diana@northvale.example"]);
    expect(hidden("sam.example@contoso.com")).toEqual(["sam.example@contoso.com"]);
  });
  it("ignores handles and paths", () => {
    expect(hidden("ping @thread:thr_abc and ~/a/b.md")).toEqual([]);
  });
});

describe("phones", () => {
  it.each(["+44 7700 900123", "+1 415 555 0132", "+49 30 5550 1923", "07700 900123", "(415) 555-0132", "+44 (0)20 7946 0958", "0151 1234567"])(
    "hides %s",
    (p) => {
      expect(hidden(`call ${p} now`)).toEqual([p]);
      expect(kinds(`call ${p} now`)).toEqual(["phone"]);
    },
  );
  it.each(["2026-10-22", "14:06", "version 0.6.49", "143k tokens", "HRA 1234", "ran 12 tests in 3.2s", "id 1792565525444"])("leaves %s", (t) => {
    expect(kinds(t)).not.toContain("phone");
  });
});

describe("amounts", () => {
  it.each(["$48,000", "£1.2m", "€700", "$1.6", "USD 5k", "700 EUR", "$22,750.50", "€ 900", "48.000 €", "£250k"])("hides %s", (a) => {
    expect(hidden(`deal ${a} closed`)).toEqual([a]);
  });
  it.each(["40x cheaper", "5% lead-gen", "Opus 5.5", "2.7x slower", "100 mods"])("leaves %s", (t) => {
    expect(kinds(t)).not.toContain("amount");
  });
});

describe("bank and tax numbers", () => {
  it("hides IBANs", () => {
    expect(hidden("IBAN DE89 3704 0044 0532 0130 00 please")).toEqual(["DE89 3704 0044 0532 0130 00"]);
    expect(hidden("GB29NWBK60161331926819")).toEqual(["GB29NWBK60161331926819"]);
  });
  it("hides VAT and Steuernummer", () => {
    expect(hidden("USt-IdNr DE123456789")).toEqual(["DE123456789"]);
    expect(hidden("Steuernummer 123/456/78901")).toEqual(["123/456/78901"]);
  });
  it("leaves dates", () => {
    expect(kinds("on 22/10/2026")).toEqual([]);
  });
});

describe("names", () => {
  it("hides first-last pairs from the video table", () => {
    for (const n of ["Diana Sampleford", "Priya Shah", "Theo Example", "Maya Lopez", "Sam Carter", "Lena Musterfrau"]) {
      expect(hidden(`${n} asked for a call`)).toEqual([n]);
    }
  });
  it("strips a leading verb", () => {
    expect(hidden("Call Maya Lopez on Thursday")).toEqual(["Maya Lopez"]);
  });
  it("hides known people, including single first names", () => {
    expect(hidden("Ana Li Exampla signed")).toEqual(["Ana Li Exampla"]);
    expect(hidden("ask Rafe about it")).toEqual(["Rafe"]);
    expect(hidden("Oskar Exampleski and Tom Sampleton")).toEqual(["Oskar Exampleski", "Tom Sampleton"]);
  });
  it("hides an unambiguous first name on its own", () => {
    expect(hidden("remind Priya before Friday")).toEqual(["Priya"]);
  });
  it("does not treat ordinary words as names", () => {
    expect(hidden("We will keep it short. May is busy.")).toEqual([]);
  });
  it("hides an unknown capitalised pair in aggressive mode, not otherwise", () => {
    expect(hidden("met Zbigniew Testowski")).toEqual(["Zbigniew Testowski"]);
    expect(hidden("met Zbigniew Testowski", { ...opts, aggressiveNames: false })).toEqual([]);
  });
  it("leaves product and interface phrases", () => {
    expect(hidden("Open Claude Code and the Helper Desk panel")).toEqual([]);
    expect(hidden("Screen Share is on")).toEqual([]);
  });
});

describe("companies", () => {
  it("stay readable by default and are never taken for people", () => {
    expect(hidden("Acme renewed")).toEqual([]);
    expect(hidden("Globex Pizza Ltd invoice")).toEqual([]);
  });
  it("are hidden when the setting is on", () => {
    expect(hidden("Acme renewed", { ...opts, maskCompanies: true })).toEqual(["Acme"]);
  });
});

describe("secrets", () => {
  it.each([
    "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz012345",
    "sk-proj-AbCdEfGhIjKlMnOpQrSt",
    "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789",
    "github_pat_11ABCDEFG0123456789_abcdefghij",
    "AKIAIOSFODNN7EXAMPLE",
    "AIzaSyA1234567890abcdefghijklmnopqrstuv",
    "xoxb-123456789012-abcdefghij",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMe",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
  ])("hides %s", (k) => {
    expect(hidden(`key is ${k} ok`)).toEqual([k]);
    expect(kinds(`key is ${k} ok`)).toEqual(["secret"]);
  });
  it("hides the value of key=value pairs, not the key", () => {
    expect(hidden("OPENROUTER_API_KEY=or-abc123def456ghi")).toEqual(["or-abc123def456ghi"]);
    expect(hidden('password: "hunter2hunter"')).toEqual(["hunter2hunter"]);
    expect(hidden("SUPABASE_SERVICE_ROLE_KEY=abc.def.ghi123")).toEqual(["abc.def.ghi123"]);
  });
  it("hides signed URL parameters and credentials in URLs", () => {
    expect(hidden("https://f003.backblazeb2.com/file/x.mp4?Authorization=3_20261024abcdef")).toEqual(["3_20261024abcdef"]);
    expect(hidden("postgres://admin:s3cretpass@db.example.com:5432/app")).toEqual(["postgres://admin:s3cretpass@db.example.com:5432"]);
  });
  it("leaves token counts and ordinary words", () => {
    expect(kinds("used 143k tokens; token count 5,000; the token was refreshed")).not.toContain("secret");
    expect(kinds("due a re-benchmark-before-being-treated-as-current and a pat-on-the-back-for-everyone")).not.toContain("secret");
  });
});

describe("register and account numbers", () => {
  it.each([
    ["HRA 1234", "1234"],
    ["HRB 98765", "98765"],
    ["vendor 500123", "500123"],
    ["VR ID 400321", "400321"],
    ["company code 2040", "2040"],
    ["BIC DEUTDEFFXXX", "DEUTDEFFXXX"],
    ["Globex Pizza Ltd (UK 12345678)", "12345678"],
    ["Kundennummer: 4711-0815", "4711-0815"],
    ["policy number 88231190", "88231190"],
    ["sort code 20-00-00", "20-00-00"],
  ])("hides the value in %s", (text, value) => {
    expect(hidden(text)).toContain(value);
  });
  it("leaves bare numbers, years and ids", () => {
    expect(hidden("id 1792565525444, UK 2026 plan, PR 1234 merged, 143k tokens")).toEqual([]);
  });
});

describe("cards", () => {
  it("hides Luhn-valid card numbers", () => {
    expect(hidden("card 4111 1111 1111 1111 exp")).toEqual(["4111 1111 1111 1111"]);
    expect(kinds("4111111111111111")).toEqual(["card"]);
  });
  it("leaves 16-digit ids that fail Luhn", () => {
    expect(kinds("run 1792565525444120")).not.toContain("card");
  });
});

describe("network", () => {
  it("hides IP addresses and private host names", () => {
    expect(hidden("server at 192.168.0.10 or 10.20.30.40:5001")).toEqual(["192.168.0.10", "10.20.30.40:5001"]);
    expect(hidden("ssh studio.tail1234.ts.net")).toEqual(["studio.tail1234.ts.net"]);
    expect(hidden("mac aa:bb:cc:dd:ee:ff")).toEqual(["aa:bb:cc:dd:ee:ff"]);
  });
  it("leaves version numbers and localhost", () => {
    expect(kinds("bb 0.46.2, SDK 0.6.49, 127.0.0.1, Opus 5.5")).not.toContain("network");
  });
});

describe("addresses", () => {
  it("hides German and UK addresses", () => {
    expect(hidden("Hauptstraße 12, 10115 Berlin")).toEqual(["Hauptstraße 12", "10115 Berlin"]);
    expect(hidden("office at 221B Baker Street, London NW1 6XE")).toEqual(["221B Baker Street", "NW1 6XE"]);
  });
  it("leaves machine names and counts", () => {
    expect(kinds("the M4 Pro and the M1; 40000 Tokens used")).not.toContain("address");
  });
});

describe("percentages", () => {
  it("are left alone unless the setting is on", () => {
    expect(kinds("5% discount, 30% of net")).toEqual([]);
    expect(hidden("5% discount, 2.5% fee, 30 per cent of net", { ...opts, maskPercentages: true })).toEqual([
      "5%",
      "2.5%",
      "30 per cent",
    ]);
  });
});

describe("people and companies from the settings", () => {
  it("ship empty", () => {
    expect(DEFAULT_KNOWN_NAMES).toEqual([]);
    expect(DEFAULT_COMPANIES).toEqual([]);
  });
  it("hides surname-only mentions of known people", () => {
    expect(hidden("Okafor approved it")).toEqual(["Okafor"]);
    expect(hidden("ask Lindqvist")).toEqual(["Lindqvist"]);
  });
  it("knows client companies", () => {
    expect(hidden("Initech USA pilot", { ...opts, maskCompanies: true })).toEqual(["Initech USA"]);
  });
});

describe("/screenshare", () => {
  it("parses the slash command", () => {
    expect(parseSlash("/screenshare")).toBe("toggle");
    expect(parseSlash(" /screen-share on ")).toBe("on");
    expect(parseSlash("/Screen share OFF")).toBe("off");
    expect(parseSlash("/screenshare please")).toBeNull();
    expect(parseSlash("turn on /screenshare")).toBeNull();
  });
});
