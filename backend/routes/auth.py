"""Optional 6-digit PIN lock.

With no PIN set the app is open. Once one is set, every /api/ route
except these needs a session that was unlocked with it. The PIN hash and
the session signing key live in DATA_DIR/lite.json, outside any database,
so switching or restoring a database never changes the lock.
"""

import json
import os
import re
import secrets
import time

from flask import Blueprint, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

from backend.db import data_dir

auth_bp = Blueprint("auth", __name__, url_prefix="/api/auth")

PIN_PATTERN = re.compile(r"\d{6}")
MAX_ATTEMPTS = 5
LOCKOUT_SECONDS = 60
_failures = {"count": 0, "locked_until": 0.0}


def _state_path():
    return data_dir() / "lite.json"


def load_state():
    path = _state_path()
    state = {}
    if path.exists():
        try:
            state = json.loads(path.read_text())
        except json.JSONDecodeError:
            state = {}
    if not state.get("secret_key"):
        state["secret_key"] = secrets.token_hex(32)
        save_state(state)
    return state


def save_state(state):
    path = _state_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=2))
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def pin_enabled():
    return bool(load_state().get("pin_hash"))


def is_unlocked():
    return not pin_enabled() or session.get("unlocked") is True


def _unlock_session():
    session.clear()
    session.permanent = True
    session["unlocked"] = True


@auth_bp.route("/status", methods=["GET"])
def status():
    return jsonify({"pin_enabled": pin_enabled(), "unlocked": is_unlocked()})


@auth_bp.route("/unlock", methods=["POST"])
def unlock():
    now = time.time()
    if now < _failures["locked_until"]:
        wait = int(_failures["locked_until"] - now) + 1
        return jsonify({"error": f"Too many attempts. Try again in {wait}s."}), 429
    pin = str((request.get_json(silent=True) or {}).get("pin") or "")
    pin_hash = load_state().get("pin_hash")
    if not pin_hash or check_password_hash(pin_hash, pin):
        _failures["count"] = 0
        _unlock_session()
        return jsonify({"ok": True})
    _failures["count"] += 1
    if _failures["count"] >= MAX_ATTEMPTS:
        _failures["count"] = 0
        _failures["locked_until"] = now + LOCKOUT_SECONDS
    return jsonify({"error": "Incorrect PIN"}), 401


@auth_bp.route("/lock", methods=["POST"])
def lock():
    session.clear()
    return jsonify({"ok": True})


@auth_bp.route("/pin", methods=["POST"])
def set_pin():
    if not is_unlocked():
        return jsonify({"error": "locked"}), 401
    pin = str((request.get_json(silent=True) or {}).get("pin") or "")
    if not PIN_PATTERN.fullmatch(pin):
        return jsonify({"error": "PIN must be exactly 6 digits"}), 400
    state = load_state()
    state["pin_hash"] = generate_password_hash(pin)
    save_state(state)
    _unlock_session()
    return jsonify({"pin_enabled": True})


@auth_bp.route("/pin", methods=["DELETE"])
def clear_pin():
    if not is_unlocked():
        return jsonify({"error": "locked"}), 401
    state = load_state()
    state.pop("pin_hash", None)
    save_state(state)
    return jsonify({"pin_enabled": False})


@auth_bp.route("/reset", methods=["POST"])
def reset_pin():
    """Clear a forgotten PIN using the PIN_RESET_KEY set on the server."""
    expected = os.environ.get("PIN_RESET_KEY", "")
    if not expected:
        return jsonify({"error": "PIN reset isn't configured on this server"}), 400
    given = str((request.get_json(silent=True) or {}).get("reset_key") or "")
    if not secrets.compare_digest(given, expected):
        return jsonify({"error": "Incorrect reset key"}), 403
    state = load_state()
    state.pop("pin_hash", None)
    save_state(state)
    _unlock_session()
    return jsonify({"pin_enabled": False})
