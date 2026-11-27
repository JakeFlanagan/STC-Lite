"""Expenses, listing templates and per-database settings."""

import json

from flask import Blueprint, jsonify, request

from backend.db import ACCOUNT_TYPE_EBAY_FEE, default_settings, get_all_settings, get_db

records_bp = Blueprint("records", __name__, url_prefix="/api")


def _amount(d):
    try:
        return float(d.get("amount") or 0), None
    except (TypeError, ValueError):
        return None, "amount must be a number"


@records_bp.route("/expenses", methods=["GET"])
def list_expenses():
    rows = get_db().execute("SELECT * FROM expenses ORDER BY expense_date DESC, id DESC").fetchall()
    return jsonify([dict(r) for r in rows])


@records_bp.route("/expenses", methods=["POST"])
def create_expense():
    d = request.get_json(silent=True) or {}
    amount, error = _amount(d)
    if error:
        return jsonify({"error": error}), 400
    db = get_db()
    cur = db.execute(
        "INSERT INTO expenses (description, category, amount, expense_date, notes) VALUES (?,?,?,?,?)",
        (d.get("description", ""), d.get("category", ""), amount, d.get("expense_date", ""), d.get("notes", "")),
    )
    db.commit()
    return jsonify(dict(db.execute("SELECT * FROM expenses WHERE id = ?", (cur.lastrowid,)).fetchone())), 201


@records_bp.route("/expenses/<int:expense_id>", methods=["PUT"])
def update_expense(expense_id):
    d = request.get_json(silent=True) or {}
    db = get_db()
    row = db.execute("SELECT * FROM expenses WHERE id = ?", (expense_id,)).fetchone()
    if not row:
        return jsonify({"error": "Not found"}), 404
    amount, error = _amount({"amount": d.get("amount", row["amount"])})
    if error:
        return jsonify({"error": error}), 400
    db.execute(
        """UPDATE expenses SET description=?, category=?, amount=?, expense_date=?, notes=?,
           updated_at=datetime('now'), version=version+1 WHERE id=?""",
        (d.get("description", row["description"]), d.get("category", row["category"]), amount,
         d.get("expense_date", row["expense_date"]), d.get("notes", row["notes"]), expense_id),
    )
    db.commit()
    return jsonify(dict(db.execute("SELECT * FROM expenses WHERE id = ?", (expense_id,)).fetchone()))


@records_bp.route("/expenses/<int:expense_id>", methods=["DELETE"])
def delete_expense(expense_id):
    db = get_db()
    db.execute("DELETE FROM expenses WHERE id = ?", (expense_id,))
    db.commit()
    return jsonify({"ok": True})


def _template_body():
    d = request.get_json(silent=True) or {}
    category = str(d.get("category") or "").strip()
    text = str(d.get("text") or "").strip()
    if not category or not text:
        return None, None, (jsonify({"error": "Category and text are required"}), 400)
    return category, text, None


@records_bp.route("/templates", methods=["GET"])
def list_templates():
    rows = get_db().execute("SELECT * FROM templates ORDER BY category, id").fetchall()
    return jsonify([dict(r) for r in rows])


@records_bp.route("/templates", methods=["POST"])
def create_template():
    category, text, error = _template_body()
    if error:
        return error
    db = get_db()
    cur = db.execute("INSERT INTO templates (category, text) VALUES (?, ?)", (category, text))
    db.commit()
    return jsonify(dict(db.execute("SELECT * FROM templates WHERE id = ?", (cur.lastrowid,)).fetchone())), 201


@records_bp.route("/templates/<int:template_id>", methods=["PUT"])
def update_template(template_id):
    category, text, error = _template_body()
    if error:
        return error
    db = get_db()
    if not db.execute("SELECT 1 FROM templates WHERE id = ?", (template_id,)).fetchone():
        return jsonify({"error": "Not found"}), 404
    db.execute("UPDATE templates SET category=?, text=?, version=version+1 WHERE id=?", (category, text, template_id))
    db.commit()
    return jsonify(dict(db.execute("SELECT * FROM templates WHERE id = ?", (template_id,)).fetchone()))


@records_bp.route("/templates/<int:template_id>", methods=["DELETE"])
def delete_template(template_id):
    db = get_db()
    db.execute("DELETE FROM templates WHERE id = ?", (template_id,))
    db.commit()
    return jsonify({"ok": True})


@records_bp.route("/settings", methods=["GET"])
def get_settings():
    return jsonify(get_all_settings(get_db()))


@records_bp.route("/settings", methods=["PUT"])
def update_settings():
    d = request.get_json(silent=True) or {}
    allowed = set(default_settings())
    updates = {k: v for k, v in d.items() if k in allowed}

    # eBay's fee follows the account type and Vinted never charges sellers,
    # so those two are pinned whatever the form sent.
    if "platform_fees" in updates or "account_type" in updates:
        current = get_all_settings(get_db())
        account = updates.get("account_type", current["account_type"])
        if account not in ACCOUNT_TYPE_EBAY_FEE:
            return jsonify({"error": "account_type must be personal or business"}), 400
        fees = updates.get("platform_fees", current["platform_fees"])
        if not isinstance(fees, dict):
            return jsonify({"error": "platform_fees must be an object"}), 400
        if "eBay" in fees:
            fees["eBay"] = {**fees["eBay"], **ACCOUNT_TYPE_EBAY_FEE[account]}
        if "Vinted" in fees:
            fees["Vinted"] = {**fees["Vinted"], "percent": 0, "fixed": 0}
        updates["platform_fees"] = fees
    if "deadstock_days" in updates:
        try:
            updates["deadstock_days"] = max(1, int(updates["deadstock_days"]))
        except (TypeError, ValueError):
            return jsonify({"error": "deadstock_days must be a whole number"}), 400

    db = get_db()
    for k, v in updates.items():
        db.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (k, json.dumps(v)))
    db.commit()
    return jsonify(get_all_settings(db))
