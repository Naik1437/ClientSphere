"""Pipeline forecast. Assumptions are returned with the result so calculations are reproducible."""
from collections import defaultdict
from typing import Literal, Optional

from pydantic import BaseModel, Field


class Opp(BaseModel):
    amount: float = Field(ge=0)
    probability: int = Field(ge=0, le=100)
    stage: str
    status: Literal["open", "won", "lost"]
    close_date: Optional[str] = None
    age_days: int = Field(default=0, ge=0)


class ForecastIn(BaseModel):
    opportunities: list[Opp] = Field(max_length=5000)


def forecast(inp: ForecastIn) -> dict:
    open_ = [o for o in inp.opportunities if o.status == "open"]
    won = [o for o in inp.opportunities if o.status == "won"]
    lost = [o for o in inp.opportunities if o.status == "lost"]
    by_month: dict[str, float] = defaultdict(float)
    for o in open_:
        by_month[o.close_date[:7] if o.close_date else "unscheduled"] += o.amount * o.probability / 100
    closed = len(won) + len(lost)
    win_rate = len(won) / closed if closed else None
    avg_won = sum(o.amount for o in won) / len(won) if won else None
    avg_cycle = sum(o.age_days for o in won) / len(won) if won else None
    velocity = None
    if win_rate is not None and avg_won is not None and avg_cycle:
        velocity = round(len(open_) * avg_won * win_rate / avg_cycle, 2)  # value per day
    stages: dict[str, int] = defaultdict(int)
    for o in open_:
        stages[o.stage] += 1
    return {
        "open_count": len(open_),
        "open_total": round(sum(o.amount for o in open_), 2),
        "weighted_total": round(sum(o.amount * o.probability / 100 for o in open_), 2),
        "won_total": round(sum(o.amount for o in won), 2),
        "win_rate": None if win_rate is None else round(win_rate, 4),
        "avg_cycle_days": None if avg_cycle is None else round(avg_cycle, 1),
        "sales_velocity_per_day": velocity,
        "by_month": {k: round(v, 2) for k, v in sorted(by_month.items())},
        "open_by_stage": dict(stages),
        "assumptions": "weighted = amount x stage probability; win_rate = won/(won+lost); velocity = open_count x avg_won_amount x win_rate / avg_won_cycle_days.",
    }
