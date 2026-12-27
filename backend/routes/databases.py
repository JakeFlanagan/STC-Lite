"""The database files themselves: create, switch, delete, back up,
restore, export and import. Backups are plain SQLite copies made with the
online backup API, so they're consistent even mid-write."""

import io
import shutil
import sqlite3
from datetime import date, datetime
from pathlib import Path

from flask import Blueprint, g, jsonify, request, send_file

from backend import db as dbm

databases_bp = Blueprint("databases", __name__, url_prefix="/api/databases")

MAX_DAILY_BACKUPS = 30


def _close_request_db():
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def _copy_db(src, dst):
    source = sqlite3.connect(str(src))
    target = sqlite3.connect(str(dst))
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()


def _backup_files(name):
    return sorted(dbm.backup_dir(name).glob("*.db"), reverse=True)


def auto_backup():
    """One backup of the active database per day, pruned to the newest
    MAX_DAILY_BACKUPS. Called before requests, so it's a no-op once today's
    file exists."""
    name = dbm.get_active_db_name()
    src = dbm.db_path(name)
    folder = dbm.backup_dir(name)
    dst = folder / f"{date.today().isoformat()}.db"
    if dst.exists() or not src.exists():
        return
    _copy_db(src, dst)
    daily = sorted(p for p in folder.glob("*.db") if len(p.stem) == 10)
    for old in daily[:-MAX_DAILY_BACKUPS]:
        old.unlink()


@databases_bp.route("", methods=["GET"])
def list_databases():
    active = dbm.get_active_db_name()
    return jsonify({"databases": dbm.list_db_names(), "active": active})


@databases_bp.route("", methods=["POST"])
def create_database():
    name = dbm.normalise_db_name((request.get_json(silent=True) or {}).get("name"))
    if not dbm.is_valid_db_name(name):
        return jsonify({"error": "Use letters, numbers and underscores only"}), 400
    if dbm.db_path(name).exists():
        return jsonify({"error": "A database with that name already exists"}), 409
    _close_request_db()
    dbm.create_database(name)
    return jsonify({"ok": True, "name": name}), 201


@databases_bp.route("/switch", methods=["POST"])
def switch_database():
    name = (request.get_json(silent=True) or {}).get("name", "")
    if not dbm.is_valid_db_name(name) or not dbm.db_path(name).exists():
        return jsonify({"error": "Not found"}), 404
    _close_request_db()
    dbm.set_active_db(name)
    return jsonify({"ok": True, "active": name})


@databases_bp.route("/<name>", methods=["DELETE"])
def delete_database(name):
    if not dbm.is_valid_db_name(name) or not dbm.db_path(name).exists():
        return jsonify({"error": "Not found"}), 404
    if name == dbm.get_active_db_name():
        return jsonify({"error": "Switch to another database before deleting this one"}), 400
    path = dbm.db_path(name)
    path.unlink()
    dbm.forget_file(path)
    shutil.rmtree(dbm.data_dir() / "backups" / name, ignore_errors=True)
    return jsonify({"ok": True})


@databases_bp.route("/backup", methods=["POST"])
def manual_backup():
    name = dbm.get_active_db_name()
    dst = dbm.backup_dir(name) / f"{datetime.now().strftime('%Y-%m-%d_%H%M%S')}.db"
    _close_request_db()
    _copy_db(dbm.db_path(name), dst)
    return jsonify({"ok": True, "file": dst.name})


@databases_bp.route("/backups", methods=["GET"])
def list_backups():
    result = []
    for p in _backup_files(dbm.get_active_db_name()):
        stat = p.stat()
        result.append({
            "file": p.name,
            "size": stat.st_size,
            "modified": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
        })
    return jsonify(result)


@databases_bp.route("/restore", methods=["POST"])
def restore_backup():
    """Replace the active database with one of its backups, after saving
    the current state as a pre-restore backup so the restore can be undone."""
    name = dbm.get_active_db_name()
    filename = Path((request.get_json(silent=True) or {}).get("file", "")).name
    backup = dbm.backup_dir(name) / filename
    if not filename or not backup.exists():
        return jsonify({"error": "Backup not found"}), 404
    if not backup.read_bytes()[:16] == dbm.SQLITE_HEADER:
        return jsonify({"error": "That backup is not a valid database"}), 400
    _close_request_db()
    live = dbm.db_path(name)
    _copy_db(live, dbm.backup_dir(name) / f"pre-restore_{datetime.now().strftime('%Y-%m-%d_%H%M%S')}.db")
    _copy_db(backup, live)
    dbm.forget_file(live)
    return jsonify({"ok": True})


@databases_bp.route("/backups/<path:filename>", methods=["DELETE"])
def delete_backup(filename):
    path = dbm.backup_dir(dbm.get_active_db_name()) / Path(filename).name
    if not path.exists():
        return jsonify({"error": "Not found"}), 404
    path.unlink()
    return jsonify({"ok": True})


@databases_bp.route("/export", methods=["GET"])
def export_database():
    name = dbm.get_active_db_name()
    _close_request_db()
    tmp = dbm.data_dir() / f".export-{name}.db"
    _copy_db(dbm.db_path(name), tmp)
    data = tmp.read_bytes()
    tmp.unlink()
    return send_file(io.BytesIO(data), as_attachment=True, download_name=f"{name}.db",
                     mimetype="application/vnd.sqlite3")


@databases_bp.route("/import", methods=["POST"])
def import_database():
    """Add an uploaded .db file as a new database and switch to it. Works
    with files exported from here or from Sole-Trader Companion."""
    uploaded = request.files.get("file")
    name = dbm.normalise_db_name(request.form.get("name") or (Path(uploaded.filename).stem if uploaded else ""))
    if uploaded is None:
        return jsonify({"error": "Choose a .db file to import"}), 400
    if not dbm.is_valid_db_name(name):
        return jsonify({"error": "Use letters, numbers and underscores only"}), 400
    if dbm.db_path(name).exists():
        return jsonify({"error": "A database with that name already exists"}), 409
    data = uploaded.read()
    if not data.startswith(dbm.SQLITE_HEADER):
        return jsonify({"error": "That file is not a SQLite database"}), 400
    path = dbm.db_path(name)
    path.write_bytes(data)
    try:
        conn = dbm.connect(path)
        conn.execute("SELECT COUNT(*) FROM items").fetchone()
        conn.close()
    except sqlite3.DatabaseError as exc:
        path.unlink()
        dbm.forget_file(path)
        return jsonify({"error": f"Could not open that database: {exc}"}), 400
    _close_request_db()
    dbm.set_active_db(name)
    return jsonify({"ok": True, "name": name}), 201
