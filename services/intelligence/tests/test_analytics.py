import time

from fastapi.testclient import TestClient

from app.main import app

c = TestClient(app)


def test_forecast_decimal_exact_and_aggregated_counts():
    o = [
        {"amount": "0.10", "probability": 50, "stage": "A", "status": "open"},
        {"amount": "0.20", "probability": 50, "stage": "A", "status": "open"},
        {"amount": "3000.00", "probability": 100, "stage": "Won", "status": "won", "count": 3, "age_days": 10},
        {"amount": "10.00", "probability": 0, "stage": "Lost", "status": "lost", "count": 1},
    ]
    r = c.post("/v1/forecast", json={"opportunities": o}).json()
    assert r["weighted_total"] == "0.15" and r["win_rate"] == 0.75 and r["avg_cycle_days"] == 10.0 and r["open_count"] == 2


def test_conversion():
    st = [{"name": "A", "position": 0}, {"name": "B", "position": 1}, {"name": "Lost", "position": 2, "is_lost": True}]
    mv = [{"from": "A", "to": "B"}, {"from": "A", "to": "B"}, {"from": "A", "to": "Lost"}, {"from": "B", "to": "A"}]
    r = c.post("/v1/conversion", json={"stages": st, "moves": mv}).json()
    assert r["stages"][0]["conversion"] == 0.6667 and r["stages"][1]["conversion"] is None


def test_priority_ranking_and_exclusion():
    leads = [{"id": "x", "score": 80, "age_days": 0}, {"id": "y", "score": 80, "age_days": 40}, {"id": "z", "score": 99, "status": "UNQUALIFIED"}]
    p = c.post("/v1/priority", json={"leads": leads}).json()
    assert [l["id"] for l in p["leads"]] == ["x", "y"] and p["leads"][0]["priority"] == 86.0


def test_benchmark_import_5000_rows():
    csv_text = "name,email,phone\n" + "".join(f"Person {i},p{i}@x.test,+1555{i:07d}\n" for i in range(5000))
    t = time.perf_counter()
    r = c.post("/v1/import/preview", json={"entity": "leads", "csv": csv_text}).json()
    dt = time.perf_counter() - t
    print(f"BENCH import_preview rows=5000 seconds={dt:.3f}")
    assert r["counts"]["valid"] == 5000 and dt < 5


def test_benchmark_forecast_20000():
    o = [{"amount": "100.00", "probability": 50, "stage": "A", "status": "open"}] * 20000
    t = time.perf_counter()
    r = c.post("/v1/forecast", json={"opportunities": o}).json()
    dt = time.perf_counter() - t
    print(f"BENCH forecast rows=20000 seconds={dt:.3f}")
    assert r["weighted_total"] == "1000000.00" and dt < 5
