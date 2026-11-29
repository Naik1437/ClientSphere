"""Stage conversion (from recorded stage moves) and lead-priority ranking. Pure, deterministic."""
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class Stage(BaseModel):
    name: str
    position: int
    is_lost: bool = False
    is_won: bool = False


class Move(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    from_: str = Field(alias="from")
    to: str


class ConversionIn(BaseModel):
    stages: list[Stage] = Field(max_length=50)
    moves: list[Move] = Field(max_length=50000)


def conversion(inp: ConversionIn) -> dict:
    pos = {s.name: s for s in inp.stages}
    rows = {s.name: {"stage": s.name, "advanced": 0, "lost": 0, "conversion": None} for s in inp.stages}
    for m in inp.moves:
        a, b = pos.get(m.from_), pos.get(m.to)
        if not a or not b or a.is_won or a.is_lost:
            continue
        if b.is_lost:
            rows[a.name]["lost"] += 1
        elif b.position > a.position:
            rows[a.name]["advanced"] += 1  # backwards moves are neither advance nor loss
    for r in rows.values():
        t = r["advanced"] + r["lost"]
        r["conversion"] = round(r["advanced"] / t, 4) if t else None
    return {
        "stages": sorted(rows.values(), key=lambda r: pos[r["stage"]].position),
        "assumptions": "conversion(stage) = forward moves / (forward moves + moves to Lost) recorded in the audit log.",
    }


class LeadIn(BaseModel):
    id: str
    score: Optional[int] = None
    status: str = "NEW"
    age_days: int = Field(default=0, ge=0)


class PriorityIn(BaseModel):
    leads: list[LeadIn] = Field(max_length=5000)
    limit: int = Field(default=20, ge=1, le=100)


def priority(inp: PriorityIn) -> dict:
    out = []
    for l in inp.leads:
        if l.status == "UNQUALIFIED":
            continue
        base = (l.score or 0) * 0.7
        recency = float(max(0, 30 - l.age_days))  # fresher leads first, 0 after 30 days
        bonus = 10 if l.status == "QUALIFIED" else 0
        out.append({"id": l.id, "priority": round(base + recency + bonus, 1),
                    "explain": {"score_x0.7": round(base, 1), "recency": recency, "qualified_bonus": bonus}})
    out.sort(key=lambda r: (-r["priority"], r["id"]))
    return {"leads": out[: inp.limit], "assumptions": "priority = 0.7*score + max(0,30-age_days) + 10 if QUALIFIED; UNQUALIFIED excluded."}
