from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from app.analytics import ConversionIn, PriorityIn, conversion, priority
from app.csvimport import PreviewIn, preview
from app.forecast import ForecastIn, forecast
from app.scoring import LeadIn, score

app = FastAPI(title="ClientSphere Intelligence", version="0.2.0")


class Echo(BaseModel):
    text: str = Field(min_length=1, max_length=500)


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": "intelligence"}


@app.post("/v1/echo")
def echo(body: Echo) -> dict:
    return {"echo": body.text}


@app.post("/v1/score")
def score_lead(body: LeadIn) -> dict:
    return score(body)


@app.post("/v1/forecast")
def forecast_ep(body: ForecastIn) -> dict:
    return forecast(body)


@app.post("/v1/conversion")
def conversion_ep(body: ConversionIn) -> dict:
    return conversion(body)


@app.post("/v1/priority")
def priority_ep(body: PriorityIn) -> dict:
    return priority(body)


@app.post("/v1/import/preview")
def import_preview(body: PreviewIn) -> dict:
    try:
        return preview(body)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
