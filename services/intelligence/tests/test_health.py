from fastapi.testclient import TestClient

from app.main import app

c = TestClient(app)


def test_health():
    assert c.get("/health").json() == {"status": "ok", "service": "intelligence"}


def test_echo_ok():
    assert c.post("/v1/echo", json={"text": "hi"}).json() == {"echo": "hi"}


def test_echo_invalid():
    assert c.post("/v1/echo", json={"text": ""}).status_code == 422
