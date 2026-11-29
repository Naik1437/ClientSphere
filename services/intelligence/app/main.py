from fastapi import FastAPI
from pydantic import BaseModel, Field

app = FastAPI(title="ClientSphere Intelligence", version="0.1.0")


class Echo(BaseModel):
    text: str = Field(min_length=1, max_length=500)


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": "intelligence"}


@app.post("/v1/echo")
def echo(body: Echo) -> dict:
    # Placeholder contract for later phases (CSV processing, scoring, forecasting).
    return {"echo": body.text}
