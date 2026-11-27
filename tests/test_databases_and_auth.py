import io
import sqlite3


def test_first_run_creates_personal_database(client):
    assert client.get("/api/databases").get_json() == {"databases": ["personal"], "active": "personal"}


def test_create_switch_delete(client, make_item):
    make_item(name="in personal")
    assert client.post("/api/databases", json={"name": "../evil"}).status_code == 400
    assert client.post("/api/databases", json={"name": "Clear Out"}).get_json()["name"] == "clear_out"
    assert client.post("/api/databases", json={"name": "clear out"}).status_code == 409
    assert client.get("/api/items").get_json() == []
    assert client.delete("/api/databases/clear_out").status_code == 400
    client.post("/api/databases/switch", json={"name": "personal"})
    assert client.get("/api/items").get_json()[0]["name"] == "in personal"
    assert client.delete("/api/databases/clear_out").status_code == 200
    assert client.get("/api/databases").get_json()["databases"] == ["personal"]


def test_daily_backup_manual_backup_and_restore(client, make_item):
    make_item(name="before")
    backups = client.get("/api/databases/backups").get_json()
    assert len(backups) == 1
    manual = client.post("/api/databases/backup").get_json()["file"]
    make_item(name="after")
    assert client.post("/api/databases/restore", json={"file": "../../lite.json"}).status_code == 404
    assert client.post("/api/databases/restore", json={"file": manual}).status_code == 200
    assert [i["name"] for i in client.get("/api/items").get_json()] == ["before"]
    files = [b["file"] for b in client.get("/api/databases/backups").get_json()]
    assert any(f.startswith("pre-restore_") for f in files)
    client.delete(f"/api/databases/backups/{manual}")
    assert manual not in [b["file"] for b in client.get("/api/databases/backups").get_json()]


def test_export_then_import(client, make_item):
    make_item(name="exported")
    data = client.get("/api/databases/export").get_data()
    assert data.startswith(b"SQLite format 3\x00")
    bad = client.post("/api/databases/import", data={"file": (io.BytesIO(b"nope"), "x.db")}, content_type="multipart/form-data")
    assert bad.status_code == 400
    resp = client.post("/api/databases/import", data={"file": (io.BytesIO(data), "copy.db")}, content_type="multipart/form-data")
    assert resp.status_code == 201 and resp.get_json()["name"] == "copy"
    assert client.get("/api/databases").get_json()["active"] == "copy"
    assert client.get("/api/items").get_json()[0]["name"] == "exported"


def test_older_database_gets_missing_columns(client, tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, primary_status TEXT NOT NULL DEFAULT 'List', sub_status TEXT NOT NULL DEFAULT 'Draft')")
    conn.execute("INSERT INTO items (name) VALUES ('legacy')")
    conn.commit()
    conn.close()
    resp = client.post("/api/databases/import", data={"file": (io.BytesIO(path.read_bytes()), "old.db")}, content_type="multipart/form-data")
    assert resp.status_code == 201
    items = client.get("/api/items").get_json()
    assert items[0]["name"] == "legacy" and items[0]["deleted_at"] == "" and items[0]["listed_on"] == []
    assert client.get("/api/stats").status_code == 200


def test_pin_lock_flow(app, client, make_item):
    make_item()
    assert client.post("/api/auth/pin", json={"pin": "12ab56"}).status_code == 400
    assert client.post("/api/auth/pin", json={"pin": "123456"}).status_code == 200
    assert client.get("/api/items").status_code == 200

    with app.test_client() as stranger:
        assert stranger.get("/api/auth/status").get_json() == {"pin_enabled": True, "unlocked": False}
        assert stranger.get("/api/items").status_code == 401
        assert stranger.delete("/api/auth/pin").status_code == 401
        assert stranger.post("/api/auth/unlock", json={"pin": "000000"}).status_code == 401
        assert stranger.post("/api/auth/unlock", json={"pin": "123456"}).status_code == 200
        assert stranger.get("/api/items").status_code == 200

    client.post("/api/auth/lock")
    assert client.get("/api/items").status_code == 401


def test_unlock_lockout_after_repeated_failures(app, client):
    client.post("/api/auth/pin", json={"pin": "123456"})
    with app.test_client() as c:
        for _ in range(5):
            c.post("/api/auth/unlock", json={"pin": "999999"})
        assert c.post("/api/auth/unlock", json={"pin": "123456"}).status_code == 429


def test_pin_reset_key(app, client, monkeypatch):
    client.post("/api/auth/pin", json={"pin": "123456"})
    with app.test_client() as c:
        assert c.post("/api/auth/reset", json={"reset_key": "x"}).status_code == 400
        monkeypatch.setenv("PIN_RESET_KEY", "letmein")
        assert c.post("/api/auth/reset", json={"reset_key": "nope"}).status_code == 403
        assert c.post("/api/auth/reset", json={"reset_key": "letmein"}).status_code == 200
        assert c.get("/api/auth/status").get_json()["pin_enabled"] is False


def test_spa_routes_and_api_404(client):
    assert client.get("/").status_code == 200
    assert client.get("/healthz").get_data(as_text=True) == "ok"
    assert client.get("/api/nope").get_json() == {"error": "Not found"}
