#!/usr/bin/env python3
"""Read the call Navi is recording right now, and pull prior-meeting context. Read-only.

  navi_live.py                      in-progress call: typed notes + transcript so far
  navi_live.py --last-min 10        only the last 10 minutes of it
  navi_live.py --latest             no call running? use the most recent finished note instead
  navi_live.py --prior <name> --n 3 last 3 filed notes with that person: Summary, Decisions, Actions only
  navi_live.py --find "town hall"   which workspace notes mention it, with matching lines (no transcripts)
  navi_live.py --since 41:10        only lines after that mm:ss mark (use the "next --since" printed last time)
  navi_live.py --raw                skip echo removal and the decision scan
  navi_live.py --db PATH --notes DIR   use a different Navi database or filed-notes folder

Defaults: Navi's database in Application Support, and ~/Documents/Navi Filed Notes.

Echo removal drops the second copy of a phrase captured on both audio channels. Never silent: the dropped
count is printed. The decision scan always covers the whole call, even with --last-min or --since.
"""
import os
import argparse, json, re, sqlite3, sys
from datetime import datetime, timezone
from pathlib import Path

DB = (Path(os.environ.get("APPDATA") or Path.home() / "AppData/Roaming") / "com.goodlad.navi/navi.db"
      if sys.platform == "win32"
      else Path.home() / "Library/Application Support/com.goodlad.navi/navi.db")
NOTES = Path.home() / "Documents/Navi Filed Notes"
KEEP = ("## Summary", "## Key points", "## Decisions", "## Actions")


def ro_connect(db):
    """Open Navi's database read-only. Nothing here writes to it."""
    return sqlite3.connect(f"{Path(db).expanduser().resolve().as_uri()}?mode=ro", uri=True)


def mmss(ms):
    s = int(ms // 1000)
    return f"{s // 60:02d}:{s % 60:02d}"


def norm(t):
    return re.findall(r"[a-z0-9']+", t.lower())


def dedupe(lines, window_ms=8000, cover=0.6):
    """Drop a line when most of its words already appeared on the other channel in the prior few seconds."""
    kept, dropped = [], 0
    for l in lines:
        words = norm(l["text"])
        if len(words) >= 3:
            recent = []
            for k in reversed(kept):
                if l["atMs"] - k["atMs"] > window_ms:
                    break
                if k["who"] != l["who"]:
                    recent += norm(k["text"])
            if recent:
                pool = set(recent)
                if sum(w in pool for w in words) / len(words) >= cover:
                    dropped += 1
                    continue
        kept.append(l)
    return kept, dropped


DECISION = re.compile(
    r"decision made|decided|let'?s (make|go|do|use|put|stick|retire|move|call|keep|park|drop)|"
    r"we'?ll go with|going with|agreed|approved|green ?light|settled|makes sense|that'?s the (call|plan)|"
    r"comfortable (retiring|with)|we('re| are) (retiring|parking|moving|going)|not yet|do not want to|"
    r"i (will|'ll) (follow up|send|confirm|incorporate)|action item|owe",
    re.I,
)


def fmt(l):
    return f"[{mmss(l['atMs'])}] {'You' if l['who'] == 'you' else 'Them'}: {l['text']}"


def decision_scan(lines):
    hits = [i for i, l in enumerate(lines) if DECISION.search(l["text"])]
    if not hits:
        return "DECISION SCAN: no decision-language lines found."
    show = sorted({j for i in hits for j in (i - 1, i, i + 1) if 0 <= j < len(lines)})
    out, prev = ["DECISION SCAN (whole call; candidates only, a spoken call outranks an older note that says parked):"], None
    for j in show:
        if prev is not None and j != prev + 1:
            out.append("  ...")
        out.append(("* " if j in hits else "  ") + fmt(lines[j]))
        prev = j
    return "\n".join(out)


def live(a):
    con = ro_connect(a.db)
    q = "select id,title,created_at,duration_ms,status,my_notes,transcript from notes where status in ('recording','writing') order by ts desc limit 1"
    row = con.execute(q).fetchone()
    note_of = "in progress"
    if not row:
        if not a.latest:
            print("No call is being recorded in Navi right now. Start notes in Navi (Take notes), or use --latest to read the most recent finished note.")
            return 1
        row = con.execute("select id,title,created_at,duration_ms,status,my_notes,transcript from notes order by ts desc limit 1").fetchone()
        note_of = "most recent finished note (no call running)"
    nid, title, created, dur, status, mine, tr = row
    lines = json.loads(tr or "[]")
    start = datetime.fromisoformat(created)
    elapsed = (datetime.now(timezone.utc) - start.astimezone(timezone.utc)).total_seconds() / 60
    last_ms = lines[-1]["atMs"] if lines else 0
    print(f"CALL: {title}  [{note_of}; status {status}]")
    print(f"Started {start.strftime('%Y-%m-%d %H:%M')}; transcript runs to {mmss(last_ms)}; {len(lines)} lines"
          + (f"; about {elapsed:.0f} min elapsed" if status in ("recording", "writing") else ""))
    print('Speakers: "You" is the user who recorded the call. "Them" is everyone else on the call (not separated).')
    if mine.strip():
        print("\nTYPED NOTES:\n" + mine.strip())
    clean, dropped = (lines, 0) if a.raw else dedupe(lines)
    if not a.raw:
        print(f"Echo removal: {dropped} duplicate lines dropped of {len(lines)}.")
        print("\n" + decision_scan(clean))
    cutoff = max(0, last_ms - a.last_min * 60000) if a.last_min else 0
    if a.since:
        m, sec = a.since.split(":")
        cutoff = max(cutoff, (int(m) * 60 + int(sec)) * 1000)
    sel = [l for l in clean if l["atMs"] >= cutoff] if cutoff else clean
    label = " (last %d min)" % a.last_min if a.last_min else (" (since %s)" % a.since if a.since else "")
    print(f"\nTRANSCRIPT{label}:")
    rendered = [fmt(l) for l in sel]
    total, keep_from = 0, len(rendered)
    for i in range(len(rendered) - 1, -1, -1):
        total += len(rendered[i]) + 1
        if total > a.max_chars:
            break
        keep_from = i
    if keep_from > 0:
        cut_to = mmss(sel[keep_from]["atMs"])
        print(f"WARNING: output cap hit. Dropped {keep_from} lines, everything before {cut_to}. "
              f"Raise --max-chars or read that span with --since/--last-min before claiming nothing was decided early.")
    print("\n".join(rendered[keep_from:]))
    print(f"\nnext --since {mmss(last_ms)}")
    return 0


def front_and_body(t):
    m = re.match(r"---\n(.*?)\n---\n", t, re.S)
    return (m.group(1), t[m.end():]) if m else ("", t)


def sections(body):
    out, keep, cur = [], False, None
    for l in body.split("\n"):
        if l.startswith("## "):
            keep = l.strip() in KEEP
            if l.strip() == "## Transcript":
                break
        if keep:
            out.append(l)
        if l.startswith("> Who:"):
            out.insert(0, l)
    return "\n".join(out).strip()


def files(notes):
    return sorted(Path(notes).expanduser().glob("*.md"), reverse=True)


def prior(a):
    name = a.prior.lower()
    n = 0
    for f in files(a.notes):
        t = f.read_text(errors="ignore")
        fm, body = front_and_body(t)
        att = re.search(r"^attendees:\s*(.*)$", fm, re.M)
        title = re.search(r'^title:\s*"(.*)"', fm, re.M)
        if name in (att.group(1).lower() if att else "") or name in (title.group(1).lower() if title else ""):
            print(f"\n=== {f.name}")
            print(sections(body) or "(no summary sections)")
            n += 1
            if n >= a.n:
                break
    if n == 0:
        print(f"No workspace notes list '{a.prior}' as an attendee or in the title. Notes only appear after intake runs.")
    return 0


def find(a):
    pat = re.compile(re.escape(a.find), re.I)
    hits = 0
    for f in files(a.notes):
        fm, body = front_and_body(f.read_text(errors="ignore"))
        lines = [l for l in sections(body).split("\n") if pat.search(l)]
        # A topic tag counts as a match too (front matter `topics:` line, added at intake).
        lines += [l for l in fm.split("\n") if l.startswith("topics:") and pat.search(l)]
        if lines:
            hits += 1
            print(f"\n=== {f.name}")
            for l in lines[:6]:
                print("  " + l[:220])
    if not hits:
        print(f"No matches for '{a.find}' in summaries, decisions, or actions. Notes only appear after intake runs.")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--last-min", type=int)
    ap.add_argument("--latest", action="store_true")
    ap.add_argument("--max-chars", type=int, default=100000)
    ap.add_argument("--since")
    ap.add_argument("--raw", action="store_true")
    ap.add_argument("--prior")
    ap.add_argument("--n", type=int, default=3)
    ap.add_argument("--find")
    ap.add_argument("--db", default=str(DB), help="Navi database (opened read-only)")
    ap.add_argument("--notes", default=str(NOTES), help="folder of filed meeting notes")
    a = ap.parse_args()
    if a.prior:
        return prior(a)
    if a.find:
        return find(a)
    return live(a)


if __name__ == "__main__":
    sys.exit(main())
