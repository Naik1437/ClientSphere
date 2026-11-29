"""Pipeline forecast using Decimal money math. Assumptions are returned so results are reproducible."""
from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal, Optional

from pydantic import BaseModel, Field

CENT = Decimal("0.01")


def q(d: Decimal) -> str:
    return str(d.quantize(CENT, rounding=ROUND_HALF_UP))


class Opp(BaseModel):
    amount: Decimal = Field(ge=0)  # total for `count` deals (rows may be pre-aggregated by the API)
    probability: int = Field(ge=0, le=100)
    stage: str
    status: Literal["open", "won", "lost"]
    close_date: Optional[str] = None
    age_days: int = Field(default=0, ge=0)  # mean age of the aggregated deals
    count: int = Field(default=1, ge=1)


class ForecastIn(BaseModel):
    opportunities: list[Opp] = Field(max_length=20000)


def forecast(inp: ForecastIn) -> dict:
    open_ = [o for o in inp.opportunities if o.status == "open"]
    won = [o for o in inp.opportunities if o.status == "won"]
    lost = [o for o in inp.opportunities if o.status == "lost"]
    n_open, n_won, n_lost = sum(o.count for o in open_), sum(o.count for o in won), sum(o.count for o in lost)
    by_month: dict = defaultdict(Decimal)
    for o in open_:
        by_month[o.close_date[:7] if o.close_date else "unscheduled"] += o.amount * o.probability / 100
    closed = n_won + n_lost
    win_rate = Decimal(n_won) / Decimal(closed) if closed else None
    won_total = sum((o.amount for o in won), Decimal(0))
    avg_won = won_total / n_won if n_won else None
    avg_cycle = Decimal(sum(o.age_days * o.count for o in won)) / n_won if n_won else None
    velocity = None
    if win_rate is not None and avg_won is not None and avg_cycle:
        velocity = q(Decimal(n_open) * avg_won * win_rate / avg_cycle)  # value per day
    stages: dict = defaultdict(int)
    for o in open_:
        stages[o.stage] += o.count
    return {
        "open_count": n_open,
        "open_total": q(sum((o.amount for o in open_), Decimal(0))),
        "weighted_total": q(sum((o.amount * o.probability / 100 for o in open_), Decimal(0))),
        "won_total": q(won_total),
        "win_rate": None if win_rate is None else float(round(win_rate, 4)),
        "avg_cycle_days": None if avg_cycle is None else float(round(avg_cycle, 1)),
        "sales_velocity_per_day": velocity,
        "by_month": {k: q(v) for k, v in sorted(by_month.items())},
        "open_by_stage": dict(stages),
        "assumptions": "Decimal math, half-up cents. weighted = amount x stage probability; win_rate = won/(won+lost); velocity = open_count x avg_won_amount x win_rate / avg_won_cycle_days.",
    }
