import pytest


@pytest.fixture()
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("STC_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("PIN_RESET_KEY", raising=False)
    from backend import db
    from backend.app import create_app
    from backend.routes import auth

    db._checked_files.clear()
    auth._failures.update(count=0, locked_until=0.0)
    application = create_app()
    application.config["TESTING"] = True
    return application


@pytest.fixture()
def client(app):
    with app.test_client() as c:
        yield c


@pytest.fixture()
def make_item(client):
    def make(**fields):
        body = {"name": "Thing", **fields}
        resp = client.post("/api/items", json=body)
        assert resp.status_code == 201, resp.get_json()
        return resp.get_json()["item"]
    return make
