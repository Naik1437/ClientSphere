from fastapi.testclient import TestClient

from app.main import app

c = TestClient(app)


def test_score_explainable_and_deterministic():
    body = {"email": "a@b.co", "phone": "+15551234567", "company": "X", "source": "referral", "engagement": 5}
    a, b = c.post("/v1/score", json=body).json(), c.post("/v1/score", json=body).json()
    assert a == b and a["score"] == 15 + 10 + 10 + 25 + 20
    assert {f["name"] for f in a["factors"]} == {"email", "phone", "company", "source", "engagement"}


def test_score_cap_and_validation():
    assert c.post("/v1/score", json={"engagement": 11}).status_code == 422
    assert c.post("/v1/score", json={"email": "a@b.co", "weights": {"email": 500}}).json()["score"] == 100


def test_forecast():
    o = [
        {"amount": 1000, "probability": 50, "stage": "Proposal", "status": "open", "close_date": "2026-12-15"},
        {"amount": 500, "probability": 10, "stage": "Prospecting", "status": "open"},
        {"amount": 2000, "probability": 100, "stage": "Won", "status": "won", "age_days": 20},
        {"amount": 100, "probability": 0, "stage": "Lost", "status": "lost"},
    ]
    r = c.post("/v1/forecast", json={"opportunities": o}).json()
    assert r["weighted_total"] == 550 and r["win_rate"] == 0.5 and r["by_month"]["2026-12"] == 500
    assert r["sales_velocity_per_day"] == round(2 * 2000 * 0.5 / 20, 2)
    assert c.post("/v1/forecast", json={"opportunities": []}).json()["win_rate"] is None


def test_import_preview():
    csvt = "name,Email,phone\nAnn,ANN@x.io,+1 555 123 4567\nBob,bad,\nAnn Two,ann@x.io,\n,x@y.io,\nCarl,c@x.io,12\nDee,old@x.io,\n"
    r = c.post("/v1/import/preview", json={"entity": "leads", "csv": csvt, "existing": [{"name": "Dee", "email": "old@x.io"}]}).json()
    st = [x["status"] for x in r["rows"]]
    assert st == ["valid", "invalid", "duplicate_in_file", "invalid", "invalid", "duplicate_existing"]
    assert r["rows"][0]["data"]["email"] == "ann@x.io"


def test_import_rejects_bad_headers_and_big():
    assert c.post("/v1/import/preview", json={"entity": "leads", "csv": "foo\n1\n"}).status_code == 422
    big = "name\n" + "x\n" * 5001
    assert c.post("/v1/import/preview", json={"entity": "leads", "csv": big}).status_code == 422
