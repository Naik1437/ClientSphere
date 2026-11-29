"""Explainable lead scoring. Pure function: same input -> same output (reproducible)."""
from typing import Optional

from pydantic import BaseModel, Field

SOURCE_POINTS = {"referral": 25, "event": 15, "web": 10, "cold": 0}
DEFAULT_WEIGHTS = {"email": 15, "phone": 10, "company": 10, "engagement_per_point": 4, "max_engagement": 10}


class LeadIn(BaseModel):
    email: Optional[str] = None
    phone: Optional[str] = None
    company: Optional[str] = None
    source: Optional[str] = None
    engagement: int = Field(default=0, ge=0, le=10)
    weights: Optional[dict] = None


def score(lead: LeadIn) -> dict:
    w = {**DEFAULT_WEIGHTS, **(lead.weights or {})}
    factors = []

    def add(name: str, pts: int, reason: str):
        factors.append({"name": name, "points": pts, "reason": reason})

    add("email", w["email"] if lead.email else 0, "email present" if lead.email else "no email")
    add("phone", w["phone"] if lead.phone else 0, "phone present" if lead.phone else "no phone")
    add("company", w["company"] if lead.company else 0, "company known" if lead.company else "company unknown")
    src = (lead.source or "").strip().lower()
    add("source", SOURCE_POINTS.get(src, 5 if src else 0), "source " + (src or "unknown"))
    eng = min(lead.engagement, int(w["max_engagement"])) * int(w["engagement_per_point"])
    add("engagement", eng, f"engagement {lead.engagement}/10")
    total = max(0, min(100, sum(f["points"] for f in factors)))
    return {"score": total, "factors": factors, "assumptions": "Linear weighted sum capped at 100; weights overridable per request."}
