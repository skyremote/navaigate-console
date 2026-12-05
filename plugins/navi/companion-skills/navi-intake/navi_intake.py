#!/usr/bin/env python3
"""Navi intake: copy Navi call notes into the workspace with searchable front matter.

Read-only against Navi (database opened read-only, source files never modified).
Never overwrites an existing filed note. Idempotent via navi_id.

Flags:
  --out DIR          filed-notes folder (default ~/Documents/Navi Filed Notes)
  --db PATH          Navi database (default Navi's Application Support database)
  --me "Full Name"   your own name, left out of the attendee list (default: none)
  --initiatives FILE optional JSON object mapping an initiative label to a regex
  --teams-dir DIR    optional folder of saved Teams transcripts to link to notes
"""
import os
import argparse, json, re, sqlite3, sys
from datetime import datetime, timedelta
from pathlib import Path

DB = (Path(os.environ.get("APPDATA") or Path.home() / "AppData/Roaming") / "com.goodlad.navi/navi.db"
      if sys.platform == "win32"
      else Path.home() / "Library/Application Support/com.goodlad.navi/navi.db")
DEFAULT_OUT = Path.home() / "Documents/Navi Filed Notes"
PERSONAL = r"\b(health|doctor|medical|surgery|hospital|vision|ct scan|salary|compensation|severance|layoff|therapy|interview)\b"


def parse_hints(path):
    if not path:
        return []
    events = json.loads(Path(path).read_text())
    for e in events:
        e["_s"] = datetime.fromisoformat(e["start"])
        e["_e"] = datetime.fromisoformat(e["end"])
    return events


def overlap_min(a0, a1, b0, b1):
    lo, hi = max(a0, b0), min(a1, b1)
    return max(0.0, (hi - lo).total_seconds() / 60)


def match_calendar(start, end, events):
    dur = max((end - start).total_seconds() / 60, 1)
    scored = []
    for e in events:
        ov = overlap_min(start, end, e["_s"], e["_e"])
        edur = max((e["_e"] - e["_s"]).total_seconds() / 60, 1)
        score = ov / min(dur, edur)
        if score >= 0.4:
            scored.append((ov, score, e))
    scored.sort(key=lambda t: (-t[0], -t[1]))
    if not scored:
        return None, "none", []
    best = scored[0]
    alts = [t[2]["subject"] for t in scored[1:] if t[0] >= 0.8 * best[0]]
    conf = "high" if best[1] >= 0.7 else "medium"
    if alts:
        conf = "ambiguous"
    return best[2], conf, alts


def classify(subject, title, people, count):
    """Calendar facts first (who was there), then keywords. Topic never decides the type."""
    if subject:
        if count > 10:
            return "company-org"
        if count == 1:
            return "one-on-one"
        text = subject.lower()
        if re.search(r"demo day|stand-?up", text):
            return "standup"
        if re.search(r"team meeting|team sync|retrospective|retro\b", text):
            return "team"
        return "working-session"
    text = (title or "").lower()
    if re.search(r"1:1|one-on-one|one on one|catch-up with", text):
        return "one-on-one"
    if re.search(r"demo day|stand-?up", text):
        return "standup"
    if re.search(r"team meeting|team sync|retrospective", text):
        return "team"
    return "working-session"


WHO_MARK = "> Who:"


def who_line(mtype, people, conf):
    """One-on-one with exactly one other person: say who 'Them' is. Never guesses for groups."""
    if mtype != "one-on-one" or len(people) != 1:
        return ""
    name = people[0]
    if conf == "high":
        return (f'{WHO_MARK} the user and {name}. In the transcript below, "Them" is {name} '
                f"(from the calendar invite).")
    return (f'{WHO_MARK} Likely the user and {name}. "Them" is probably {name}, but the calendar match is '
            f"{conf}, so confirm before attributing anything.")


def insert_who(body, line):
    if not line or WHO_MARK in body[:1500]:
        return body
    head, sep, rest = body.partition("\n")
    return f"{head}\n\n{line}\n{rest}" if sep else f"{head}\n\n{line}\n"


def backfill(out, dry):
    n = 0
    for f in sorted(out.glob("*.md")):
        t = f.read_text()
        m = re.match(r"---\n(.*?)\n---\n", t, re.S)
        if not m or WHO_MARK in t[:3000]:
            continue
        fm = m.group(1)
        mt = re.search(r'^meeting_type:\s*"([^"]*)"', fm, re.M)
        at = re.search(r"^attendees:\s*(\[.*\])", fm, re.M)
        cf = re.search(r'^calendar_match:\s*"([^"]*)"', fm, re.M)
        if not (mt and at and cf):
            continue
        line = who_line(mt.group(1), json.loads(at.group(1)), cf.group(1))
        if not line:
            continue
        print(("would add" if dry else "added"), "->", f.name[:70], "|", line[:60])
        if not dry:
            f.write_text(t[: m.end()] + insert_who(t[m.end():], line))
        n += 1
    print(f"{n} notes")


def teams_index(d):
    """Saved Teams transcripts: (filename, start, end) as naive local wall-clock times."""
    out = []
    for f in sorted(d.glob("*.md")) if d and d.exists() else []:
        head = f.read_text(errors="ignore")[:900]
        dm = re.search(r"^date:\s*(\d{4}-\d{2}-\d{2})", head, re.M)
        tm = re.search(r"^time:\s*(\d{1,2}:\d{2})-(\d{1,2}:\d{2})", head, re.M)
        if dm and tm:
            out.append((f.name, datetime.fromisoformat(f"{dm.group(1)}T{int(tm.group(1).split(':')[0]):02d}:{tm.group(1).split(':')[1]}"),
                        datetime.fromisoformat(f"{dm.group(1)}T{int(tm.group(2).split(':')[0]):02d}:{tm.group(2).split(':')[1]}")))
    return out


def teams_companion(start, end, index):
    s0, e0 = start.replace(tzinfo=None), end.replace(tzinfo=None)
    best = None
    for name, ts, te in index:
        ov = overlap_min(s0, e0, ts, te)
        short = max(min((e0 - s0).total_seconds(), (te - ts).total_seconds()) / 60, 1)
        if ov / short >= 0.5 and (best is None or ov > best[0]):
            best = (ov, name)
    return best[1] if best else ""


def slug(s, n=80):
    s = re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")
    return s[:n].rstrip("-") or "note"


def yaml_val(v):
    return json.dumps(v, ensure_ascii=False)


def load_initiatives(path):
    """Optional {label: regex} from a JSON file. Empty when no file is given."""
    if not path:
        return {}
    return json.loads(Path(path).read_text())


def existing_ids(out):
    ids = {}
    for f in out.glob("*.md"):
        m = re.search(r"^navi_id:\s*\"?([^\"\n]+)\"?", f.read_text(errors="ignore")[:600], re.M)
        if m:
            ids[m.group(1).strip()] = f.name
    return ids


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--hints", help="JSON file of calendar events: subject,start,end,attendees")
    ap.add_argument("--since", help="YYYY-MM-DD, only notes starting on/after this date")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--backfill-who", action="store_true", help="add the Who line to existing one-on-one notes")
    ap.add_argument("--db", default=str(DB), help="Navi database (opened read-only)")
    ap.add_argument("--me", default="", help="your own name, left out of the attendee list")
    ap.add_argument("--initiatives", help="JSON file: {label: regex} for initiative tags")
    ap.add_argument("--teams-dir", help="folder of saved Teams transcripts to link to notes")
    a = ap.parse_args()

    out = Path(a.out).expanduser()
    if a.backfill_who:
        return backfill(out, a.dry_run)
    events = parse_hints(a.hints)
    initiatives = load_initiatives(a.initiatives)
    me = a.me.strip().lower()
    con = sqlite3.connect(f"{Path(a.db).expanduser().resolve().as_uri()}?mode=ro", uri=True)
    rows = con.execute(
        "select id, created_at, duration_ms, title, app, status, file_path, notes_md from notes order by ts"
    ).fetchall()
    if not a.dry_run:
        out.mkdir(parents=True, exist_ok=True)
    seen = existing_ids(out) if out.exists() else {}
    tindex = teams_index(Path(a.teams_dir).expanduser() if a.teams_dir else None)

    print(f"{'date':10}  {'type':16} {'match':10} title")
    wrote = skipped = 0
    for nid, created, dur_ms, title, app, status, fpath, notes_md in rows:
        if nid in seen:
            skipped += 1
            continue
        if status != "done":
            print(f"skip (status {status}): {title}")
            continue
        start = datetime.fromisoformat(created)
        end = start + timedelta(milliseconds=dur_ms)
        if a.since and start.date().isoformat() < a.since:
            continue
        src = Path(fpath) if fpath else None
        if not src or not src.exists():
            print(f"skip (source file missing): {title}")
            continue
        body = src.read_text()

        ev, conf, alts = match_calendar(start, end, events)
        people = []
        count = 0
        if ev:
            for n in ev.get("attendees", []):
                if " " in n and n.lower() != me:
                    people.append(n)
            count = len(people)
        mtype = classify(ev["subject"] if ev else "", title, people, count)
        hay = f"{title} {ev['subject'] if ev else ''}".lower()
        inits = [k for k, rx in initiatives.items() if re.search(rx, hay)]
        review = []
        if conf in ("none", "medium", "ambiguous"):
            review.append(f"attendees-unconfirmed ({conf} calendar match)")
        if re.search(PERSONAL, notes_md or "", re.I):
            review.append("possible-personal-content")
        if not ev and mtype == "working-session":
            review.append("meeting-type-guessed")

        fm = ["---", f"navi_id: {yaml_val(nid)}", f"title: {yaml_val(title)}", "type: note", "source: navi",
              f"created: {yaml_val(start.isoformat())}", f"ended: {yaml_val(end.isoformat())}",
              f"duration_min: {round(dur_ms/60000)}", f"meeting_type: {yaml_val(mtype)}",
              f"attendees: {yaml_val(people[:15])}", f"attendee_count: {count}",
              f"initiatives: {yaml_val(inits)}", f"calendar_event: {yaml_val(ev['subject'] if ev else '')}",
              f"calendar_match: {yaml_val(conf)}"]
        if alts:
            fm.append(f"calendar_alternatives: {yaml_val(alts)}")
        comp = teams_companion(start, end, tindex)
        if comp:
            fm.append(f"teams_transcript: {yaml_val(comp)}")
        fm += [f"app: {yaml_val(app or '')}", f"needs_review: {yaml_val(review)}", "---", ""]

        name = f"{start.date().isoformat()}-{slug(title)}.md"
        if (out / name).exists():
            name = f"{start.date().isoformat()}-{start.strftime('%H%M')}-{slug(title)}.md"
        print(f"{start.date()}  {mtype:16} {conf:10} {title[:70]}")
        if not a.dry_run:
            (out / name).write_text("\n".join(fm) + insert_who(body, who_line(mtype, people, conf)))
        wrote += 1
    print(f"\n{'would write' if a.dry_run else 'wrote'} {wrote}, already present {skipped}")


if __name__ == "__main__":
    sys.exit(main())
