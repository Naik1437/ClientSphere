"""Bounded CSV parse, normalization, validation and duplicate detection (tenant data is passed in, never fetched)."""
import csv
import io
import re
from difflib import SequenceMatcher
from typing import Literal, Optional

from pydantic import BaseModel, Field

MAX_ROWS = 5000
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SCHEMA = {
    "leads": {"required": ["name"], "all": ["name", "email", "phone", "source", "company"]},
    "contacts": {"required": ["firstName", "lastName"], "all": ["firstName", "lastName", "email", "phone", "title"]},
}


class Existing(BaseModel):
    name: str = ""
    email: Optional[str] = None


class PreviewIn(BaseModel):
    entity: Literal["leads", "contacts"]
    csv: str = Field(max_length=1_000_000)
    existing: list[Existing] = Field(default_factory=list, max_length=5000)


def norm_phone(p: str) -> Optional[str]:
    digits = re.sub(r"[^\d+]", "", p or "")
    n = len(re.sub(r"\D", "", digits))
    return digits if 7 <= n <= 15 else None


def preview(inp: PreviewIn) -> dict:
    sc = SCHEMA[inp.entity]
    reader = csv.DictReader(io.StringIO(inp.csv))
    headers = {h.strip().lower(): h for h in (reader.fieldnames or [])}
    colmap = {c: headers[c.lower()] for c in sc["all"] if c.lower() in headers}
    missing = [c for c in sc["required"] if c not in colmap]
    if missing:
        raise ValueError("missing required columns: " + ", ".join(missing))
    ex_emails = {(e.email or "").strip().lower() for e in inp.existing if e.email}
    ex_names = [(e.name or "").strip().lower() for e in inp.existing if e.name]
    seen: set = set()
    seen_names: set = set()
    ex_name_set = set(ex_names)
    rows, counts = [], {"valid": 0, "invalid": 0, "duplicate_in_file": 0, "duplicate_existing": 0, "candidate": 0}
    for i, raw in enumerate(reader, start=2):  # header is line 1
        if i - 1 > MAX_ROWS:
            raise ValueError(f"too many rows (max {MAX_ROWS})")
        d = {c: (raw.get(colmap[c]) or "").strip() for c in colmap}
        errs = [f"{c} required" for c in sc["required"] if not d.get(c)]
        if d.get("email"):
            d["email"] = d["email"].lower()
            if not EMAIL_RE.match(d["email"]):
                errs.append("invalid email")
        if d.get("phone"):
            ph = norm_phone(d["phone"])
            if ph is None:
                errs.append("invalid phone")
            else:
                d["phone"] = ph
        status = "valid"
        if errs:
            status = "invalid"
        elif d.get("email") and d["email"] in seen:
            status = "duplicate_in_file"
        elif d.get("email") and d["email"] in ex_emails:
            status = "duplicate_existing"
        else:
            full = (d.get("name") or f"{d.get('firstName', '')} {d.get('lastName', '')}").strip().lower()
            if not d.get("email") and full in ex_name_set:
                status = "duplicate_existing"  # no email to key on: exact name match is a duplicate (A15.F01)
            elif not d.get("email") and full in seen_names:
                status = "duplicate_in_file"
            elif any(SequenceMatcher(None, full, n).ratio() >= 0.92 for n in ex_names):
                status = "candidate"  # likely duplicate by name; kept, flagged for review
        if status in ("valid", "candidate"):
            if d.get("email"):
                seen.add(d["email"])
            else:
                seen_names.add((d.get("name") or f"{d.get('firstName', '')} {d.get('lastName', '')}").strip().lower())
        counts[status] += 1
        rows.append({"row": i, "status": status, "data": d, "errors": errs})
    return {"total": len(rows), "counts": counts, "rows": rows}
