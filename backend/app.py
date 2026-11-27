import os
from datetime import timedelta

from flask import Flask, jsonify, request

from backend.db import close_db
from backend.routes.auth import auth_bp, is_unlocked, load_state
from backend.routes.dashboard import dashboard_bp
from backend.routes.databases import auto_backup, databases_bp
from backend.routes.items import items_bp
from backend.routes.records import records_bp
from backend.routes.tax import tax_bp


def create_app():
    app = Flask(__name__, static_folder="../frontend", static_url_path="")
    app.secret_key = load_state()["secret_key"]
    app.config.update(
        PERMANENT_SESSION_LIFETIME=timedelta(days=30),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Strict",
        SESSION_COOKIE_SECURE=os.environ.get("SESSION_COOKIE_SECURE", "0") == "1",
        MAX_CONTENT_LENGTH=64 * 1024 * 1024,
    )
    app.teardown_appcontext(close_db)

    for bp in (auth_bp, items_bp, dashboard_bp, tax_bp, records_bp, databases_bp):
        app.register_blueprint(bp)

    @app.before_request
    def gate():
        if not request.path.startswith("/api/") or request.path.startswith("/api/auth/"):
            return None
        if not is_unlocked():
            return jsonify({"error": "locked"}), 401
        auto_backup()
        return None

    @app.route("/")
    def index():
        return app.send_static_file("index.html")

    @app.route("/healthz")
    def healthz():
        return "ok"

    @app.errorhandler(404)
    def not_found(_e):
        if request.path.startswith("/api/"):
            return jsonify({"error": "Not found"}), 404
        return app.send_static_file("index.html")

    return app


app = create_app()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=os.environ.get("FLASK_DEBUG") == "1")
