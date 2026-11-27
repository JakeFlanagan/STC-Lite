"""Items: CRUD, the status pipeline, activity log, price and sale history."""

import csv
import io
import json
from datetime import datetime

from flask import Blueprint, jsonify, request

from backend.db import get_db, row_to_dict

items_bp = Blueprint("items", __name__, url_prefix="/api/items")

EDITABLE_ITEM_COLUMNS = {
    "name", "primary_status", "sub_status", "listed_on", "sold_on",
    "buyer_name", "cost_price", "sale_price", "fees", "shipping_cost",
    "shipping_method", "packed", "has_photos", "tracking_ref",
    "return_tracking_ref", "return_shipping_method", "source", "status_date",
    "paid_date", "pending_payment_date", "reduced_at", "reimbursed", "reimbursed_amount",
    "refund_amount", "return_shipping_cost", "listing_title", "listing_description", "archived",
    "notes", "relisted_count",
}
BOOLEAN_COLUMNS = ("packed", "has_photos", "reimbursed", "archived")
NUMERIC_FIELDS = (
    "cost_price", "sale_price", "fees", "shipping_cost",
    "reimbursed_amount", "refund_amount", "return_shipping_cost",
)

SUB_STATUSES = {
    "List": ["Draft", "Ready to list", "Active", "Reduced", "Relisted"],
    "Sold": ["Needs Shipping", "Shipped", "At collection point", "Pending payment", "Paid"],
    "Return": ["Label sent", "In transit", "Returned", "Lost in transit", "Defaulted"],
    "Refund": ["Partial refund", "Item lost", "Item damaged", "Cancelled by seller", "Cancelled by buyer"],
}

# The one-click "advance" path for each status. Branch outcomes (Relisted,
# Lost in transit, every Refund) are only reachable from the editor.
CHAINS = {
    "List": ["Draft", "Ready to list", "Active", "Reduced"],
    "Sold": ["Needs Shipping", "Shipped", "At collection point", "Pending payment", "Paid"],
    "Return": ["Label sent", "In transit", "Returned"],
    "Refund": [],
}

# Fields that have to be filled in before an item can move into a status.
REQUIRED_FIELDS = {
    ("List", "Ready to list"): [
        {"field": "listing_title", "type": "text", "label": "Listing title"},
        {"field": "listing_description", "type": "text", "label": "Listing description"},
        {"field": "has_photos", "type": "boolean", "label": "Has photos"},
    ],
    ("Sold", "Shipped"): [
        {"field": "tracking_ref", "type": "text", "label": "Tracking reference"},
    ],
    ("Sold", "Pending payment"): [
        {"field": "status_date", "type": "date", "label": "Payment due date"},
    ],
    ("Sold", "Paid"): [
        {"field": "paid_date", "type": "date-only", "label": "Payment date"},
    ],
    ("Return", "Label sent"): [
        {"field": "status_date", "type": "date", "label": "Return due date"},
        {"field": "return_shipping_cost", "type": "number", "label": "Return label cost"},
    ],
    ("Return", "In transit"): [
        {"field": "status_date", "type": "date", "label": "Return due date"},
        {"field": "return_tracking_ref", "type": "text", "label": "Return tracking reference"},
    ],
}

ACTIVITY_LOG_CAP = 200

IMPORT_COLUMNS = (
    "name", "primary_status", "sub_status", "sold_on", "buyer_name",
    "cost_price", "sale_price", "fees", "shipping_cost", "shipping_method",
    "tracking_ref", "source", "status_date", "paid_date", "listing_title",
    "listing_description", "notes",
)


def _now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def validate_numeric_fields(d):
    """Coerce every money field present in `d` to a float in place. SQLite
    would happily store "12" as text and break every sum after it."""
    for field in NUMERIC_FIELDS:
        if field in d:
            if d[field] is None or d[field] == "":
                d[field] = 0.0
                continue
            if isinstance(d[field], bool):
                return f"{field} must be a number"
            try:
                d[field] = float(d[field])
            except (TypeError, ValueError):
                return f"{field} must be a number"
    return None


def validate_status(ps, ss):
    if ps not in SUB_STATUSES:
        return f"unknown status {ps!r}"
    if ss not in SUB_STATUSES[ps]:
        return f"{ss!r} is not a {ps} status"
    return None


def log_activity(db, item_id, note):
    """Append an activity entry and prune to the newest ACTIVITY_LOG_CAP,
    always keeping the first "Item created" and first "Status: Sold" rows
    (the platform stats measure days-to-sell from that one)."""
    db.execute("INSERT INTO activity_log (item_id, note) VALUES (?, ?)", (item_id, note))
    count = db.execute("SELECT COUNT(*) FROM activity_log WHERE item_id = ?", (item_id,)).fetchone()[0]
    if count <= ACTIVITY_LOG_CAP:
        return
    protected = set()
    for pattern in ("Item created", "Status: Sold%"):
        row = db.execute(
            "SELECT id FROM activity_log WHERE item_id = ? AND note LIKE ? ORDER BY created_at, id LIMIT 1",
            (item_id, pattern),
        ).fetchone()
        if row:
            protected.add(row["id"])
    keep = {
        r["id"] for r in db.execute(
            "SELECT id FROM activity_log WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
            (item_id, ACTIVITY_LOG_CAP),
        )
    } | protected
    db.execute(
        f"DELETE FROM activity_log WHERE item_id = ? AND id NOT IN ({','.join('?' * len(keep))})",
        (item_id, *keep),
    )


def missing_required_fields(values, ps, ss, entering_sold=False):
    specs = list(REQUIRED_FIELDS.get((ps, ss), []))
    if entering_sold:
        specs = [{"field": "buyer_name", "type": "text", "label": "Buyer username"}] + specs
    missing = []
    for spec in specs:
        val = values.get(spec["field"])
        empty = not val if spec["type"] == "boolean" else not str(val or "").strip()
        if empty:
            missing.append(spec)
    return missing


def _get_live(db, item_id):
    return db.execute("SELECT * FROM items WHERE id = ? AND deleted_at = ''", (item_id,)).fetchone()


def _item_response(db, item_id, **extra):
    row = db.execute("SELECT * FROM items WHERE id = ?", (item_id,)).fetchone()
    return jsonify({"item": row_to_dict(row), **extra})


def insert_item(db, d):
    cur = db.execute(
        """INSERT INTO items (name, primary_status, sub_status, listed_on, sold_on,
           buyer_name, cost_price, sale_price, fees, shipping_cost, shipping_method,
           packed, has_photos, tracking_ref, return_tracking_ref, return_shipping_method,
           return_shipping_cost, source, status_date, paid_date,
           reimbursed, reimbursed_amount, refund_amount, listing_title,
           listing_description, archived, notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            d.get("name", ""),
            d.get("primary_status", "List"),
            d.get("sub_status", "Draft"),
            json.dumps(d.get("listed_on") or []),
            d.get("sold_on", ""),
            d.get("buyer_name", ""),
            d.get("cost_price", 0),
            d.get("sale_price", 0),
            d.get("fees", 0),
            d.get("shipping_cost", 0),
            d.get("shipping_method", ""),
            1 if d.get("packed") else 0,
            1 if d.get("has_photos") else 0,
            d.get("tracking_ref", ""),
            d.get("return_tracking_ref", ""),
            d.get("return_shipping_method", ""),
            d.get("return_shipping_cost", 0),
            d.get("source", ""),
            d.get("status_date", ""),
            d.get("paid_date", ""),
            1 if d.get("reimbursed") else 0,
            d.get("reimbursed_amount", 0),
            d.get("refund_amount", 0),
            d.get("listing_title", ""),
            d.get("listing_description", ""),
            1 if d.get("archived") else 0,
            d.get("notes", ""),
        ),
    )
    item_id = cur.lastrowid
    if (d.get("sale_price") or 0) > 0:
        db.execute("INSERT INTO price_history (item_id, price) VALUES (?, ?)", (item_id, d["sale_price"]))
    log_activity(db, item_id, "Item created")
    return item_id


@items_bp.route("", methods=["GET"])
def list_items():
    rows = get_db().execute("SELECT * FROM items WHERE deleted_at = '' ORDER BY id DESC").fetchall()
    return jsonify([row_to_dict(r) for r in rows])


@items_bp.route("/<int:item_id>", methods=["GET"])
def get_item(item_id):
    row = _get_live(get_db(), item_id)
    if not row:
        return jsonify({"error": "Not found"}), 404
    return jsonify(row_to_dict(row))


@items_bp.route("", methods=["POST"])
def create_item():
    d = request.get_json(silent=True) or {}
    d["name"] = str(d.get("name") or "").strip()
    if not d["name"]:
        return jsonify({"error": "name is required"}), 400
    error = validate_numeric_fields(d) or validate_status(d.get("primary_status", "List"), d.get("sub_status", "Draft"))
    if error:
        return jsonify({"error": error}), 400
    db = get_db()
    existing = db.execute(
        "SELECT id FROM items WHERE LOWER(name) = LOWER(?) AND deleted_at = ''", (d["name"],)
    ).fetchone()
    warning = f"Similar item exists (id {existing['id']})" if existing else None
    item_id = insert_item(db, d)
    db.commit()
    resp = _item_response(db, item_id, warning=warning)
    return resp, 201


@items_bp.route("/import", methods=["POST"])
def import_items():
    content = (request.get_json(silent=True) or {}).get("content", "")
    if not content.strip():
        return jsonify({"error": "No CSV content provided"}), 400
    reader = csv.DictReader(io.StringIO(content))
    if not reader.fieldnames:
        return jsonify({"error": "CSV has no header row"}), 400
    header_map = {h.lower().strip(): h for h in reader.fieldnames}
    db = get_db()
    created, skipped = 0, []
    for row_num, row in enumerate(reader, start=2):
        d = {}
        for col in IMPORT_COLUMNS:
            header = header_map.get(col)
            if header is not None and (row.get(header) or "").strip():
                d[col] = row[header].strip()
        if not d.get("name"):
            skipped.append({"row": row_num, "reason": "name is required"})
            continue
        error = validate_numeric_fields(d) or validate_status(d.get("primary_status", "List"), d.get("sub_status", "Draft"))
        if error:
            skipped.append({"row": row_num, "reason": error})
            continue
        insert_item(db, d)
        created += 1
    db.commit()
    return jsonify({"created": created, "skipped": skipped})


@items_bp.route("/csv", methods=["GET"])
def export_items_csv():
    rows = get_db().execute("SELECT * FROM items WHERE deleted_at = '' ORDER BY id").fetchall()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(IMPORT_COLUMNS)
    for r in rows:
        writer.writerow([r[c] for c in IMPORT_COLUMNS])
    return buf.getvalue(), 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": "attachment; filename=items.csv",
    }


@items_bp.route("/<int:item_id>", methods=["PUT"])
def update_item(item_id):
    """Save the full item from the editor, recording what the change
    implies: a price-history row, a status log entry, and on a relist the
    finished sale cycle archived into sale_history before it's cleared."""
    d = request.get_json(silent=True) or {}
    error = validate_numeric_fields(d)
    if error:
        return jsonify({"error": error}), 400
    db = get_db()
    old = _get_live(db, item_id)
    if not old:
        return jsonify({"error": "Not found"}), 404
    if "name" in d and not str(d["name"] or "").strip():
        return jsonify({"error": "name is required"}), 400

    new_ps = d.get("primary_status", old["primary_status"])
    new_ss = d.get("sub_status", old["sub_status"])
    error = validate_status(new_ps, new_ss)
    if error:
        return jsonify({"error": error}), 400

    # Start from the stored row so a partial body can't blank fields it
    # didn't mention.
    merged = row_to_dict(old)
    merged.update({k: v for k, v in d.items() if k in EDITABLE_ITEM_COLUMNS})

    entering_sold = new_ps == "Sold" and old["primary_status"] != "Sold"
    missing = missing_required_fields(merged, new_ps, new_ss, entering_sold=entering_sold)
    if missing:
        return jsonify({"error": "missing_fields", "missing_fields": missing}), 400

    is_relist = old["primary_status"] in ("Sold", "Return", "Refund") and new_ps == "List"
    if is_relist and (old["sold_on"] or old["buyer_name"] or old["sale_price"] or old["tracking_ref"]):
        db.execute(
            """INSERT INTO sale_history (item_id, sold_on, buyer_name, sale_price, fees,
               shipping_cost, shipping_method, tracking_ref, paid_date, refund_amount,
               reimbursed, reimbursed_amount, return_shipping_cost, ended_status)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                item_id, old["sold_on"], old["buyer_name"], old["sale_price"], old["fees"],
                old["shipping_cost"], old["shipping_method"], old["tracking_ref"], old["paid_date"],
                old["refund_amount"], old["reimbursed"], old["reimbursed_amount"], old["return_shipping_cost"],
                f"{old['primary_status']} / {old['sub_status']}",
            ),
        )
        log_activity(
            db, item_id,
            f"Sale archived: {old['sold_on'] or 'unknown platform'} / "
            f"{old['buyer_name'] or 'unknown buyer'} / {old['sale_price']}",
        )
    if is_relist:
        for field in ("sold_on", "buyer_name", "shipping_method", "tracking_ref",
                      "return_tracking_ref", "return_shipping_method", "paid_date", "status_date"):
            merged[field] = ""
        for field in ("sale_price", "fees", "shipping_cost", "refund_amount",
                      "reimbursed_amount", "return_shipping_cost"):
            merged[field] = 0
        merged["reimbursed"] = False

    new_price = merged["sale_price"]
    if new_price != old["sale_price"] and new_price > 0:
        db.execute("INSERT INTO price_history (item_id, price) VALUES (?, ?)", (item_id, new_price))

    if new_ps != old["primary_status"] or new_ss != old["sub_status"]:
        log_activity(db, item_id, f"Status: {new_ps} / {new_ss}")

    relisted_count = old["relisted_count"] + 1 if is_relist else old["relisted_count"]

    if is_relist:
        pending_payment_date = ""
        reduced_at = ""
    else:
        pending_payment_date = (
            _now() if new_ss == "Pending payment" and old["sub_status"] != "Pending payment"
            else old["pending_payment_date"]
        )
        reduced_at = _now() if new_ss == "Reduced" and old["sub_status"] != "Reduced" else old["reduced_at"]

    db.execute(
        """UPDATE items SET name=?, primary_status=?, sub_status=?, listed_on=?,
           sold_on=?, buyer_name=?, cost_price=?, sale_price=?, fees=?,
           shipping_cost=?, shipping_method=?, packed=?, has_photos=?,
           tracking_ref=?, return_tracking_ref=?, return_shipping_method=?, return_shipping_cost=?,
           source=?, status_date=?, paid_date=?, pending_payment_date=?,
           reduced_at=?, reimbursed=?, reimbursed_amount=?, refund_amount=?, listing_title=?,
           listing_description=?, archived=?, notes=?, relisted_count=?,
           updated_at=datetime('now'), version=version+1
           WHERE id=?""",
        (
            str(merged["name"]).strip(), new_ps, new_ss, json.dumps(merged["listed_on"] or []),
            merged["sold_on"], merged["buyer_name"], merged["cost_price"], new_price, merged["fees"],
            merged["shipping_cost"], merged["shipping_method"],
            1 if merged["packed"] else 0, 1 if merged["has_photos"] else 0,
            merged["tracking_ref"], merged["return_tracking_ref"], merged["return_shipping_method"],
            merged["return_shipping_cost"], merged["source"], merged["status_date"], merged["paid_date"],
            pending_payment_date, reduced_at, 1 if merged["reimbursed"] else 0,
            merged["reimbursed_amount"], merged["refund_amount"], merged["listing_title"],
            merged["listing_description"], 1 if merged["archived"] else 0, merged["notes"],
            relisted_count, item_id,
        ),
    )
    db.commit()
    return _item_response(db, item_id)


@items_bp.route("/<int:item_id>", methods=["DELETE"])
def delete_item(item_id):
    """Soft delete, so the Undo toast can bring it back with its history."""
    db = get_db()
    db.execute("UPDATE items SET deleted_at=datetime('now') WHERE id=?", (item_id,))
    db.commit()
    return jsonify({"ok": True})


@items_bp.route("/<int:item_id>/undelete", methods=["POST"])
def undelete_item(item_id):
    db = get_db()
    if not db.execute("SELECT 1 FROM items WHERE id = ?", (item_id,)).fetchone():
        return jsonify({"error": "Not found"}), 404
    db.execute("UPDATE items SET deleted_at='' WHERE id=?", (item_id,))
    db.commit()
    return _item_response(db, item_id)


@items_bp.route("/<int:item_id>/paid-date", methods=["POST"])
def set_paid_date(item_id):
    db = get_db()
    if not _get_live(db, item_id):
        return jsonify({"error": "Not found"}), 404
    paid_date = str((request.get_json(silent=True) or {}).get("paid_date") or "").strip()
    if not paid_date:
        return jsonify({
            "error": "missing_fields",
            "missing_fields": [{"field": "paid_date", "type": "date-only", "label": "Payment date"}],
        }), 400
    db.execute("UPDATE items SET paid_date=?, updated_at=datetime('now') WHERE id=?", (paid_date, item_id))
    db.commit()
    return _item_response(db, item_id)


@items_bp.route("/<int:item_id>/relist-platforms", methods=["POST"])
def relist_platforms(item_id):
    """Refresh every platform's listed date to today and restart the
    staleness clock, without touching status or price."""
    db = get_db()
    row = _get_live(db, item_id)
    if not row:
        return jsonify({"error": "Not found"}), 404
    listed_on = json.loads(row["listed_on"] or "[]")
    if not listed_on:
        return jsonify({"error": "No platforms to relist"}), 400
    today = datetime.now().strftime("%Y-%m-%d")
    for p in listed_on:
        p["date"] = today
    db.execute(
        "UPDATE items SET listed_on=?, reduced_at='', updated_at=datetime('now') WHERE id=?",
        (json.dumps(listed_on), item_id),
    )
    log_activity(db, item_id, "Relisted (platform dates refreshed)")
    db.commit()
    return _item_response(db, item_id)


@items_bp.route("/<int:item_id>/reset-relisted", methods=["POST"])
def reset_relisted_count(item_id):
    db = get_db()
    if not _get_live(db, item_id):
        return jsonify({"error": "Not found"}), 404
    db.execute("UPDATE items SET relisted_count=0 WHERE id=?", (item_id,))
    db.commit()
    return _item_response(db, item_id)


@items_bp.route("/<int:item_id>/advance", methods=["POST"])
def advance_item(item_id):
    """Move an item one step along its status chain. Fields the next step
    requires can be sent in the body; without them it answers 409 with the
    list, and the UI asks for them."""
    db = get_db()
    row = _get_live(db, item_id)
    if not row:
        return jsonify({"error": "Not found"}), 404
    d = request.get_json(silent=True) or {}
    error = validate_numeric_fields(d)
    if error:
        return jsonify({"error": error}), 400
    ps, ss = row["primary_status"], row["sub_status"]
    chain = CHAINS.get(ps, [])
    if ss not in chain or chain.index(ss) + 1 >= len(chain):
        return _item_response(db, item_id)
    new_ss = chain[chain.index(ss) + 1]

    merged = dict(row)
    for f in ("tracking_ref", "status_date", "listing_title", "listing_description", "paid_date",
              "return_tracking_ref", "return_shipping_cost"):
        if f in d:
            merged[f] = d[f]
    if "has_photos" in d:
        merged["has_photos"] = 1 if d["has_photos"] else 0

    missing = missing_required_fields(merged, ps, new_ss)
    if missing:
        return jsonify({"error": "missing_fields", "missing_fields": missing}), 409

    pending_payment_date = _now() if new_ss == "Pending payment" else row["pending_payment_date"]
    reduced_at = _now() if new_ss == "Reduced" and ss != "Reduced" else row["reduced_at"]
    db.execute(
        """UPDATE items SET sub_status=?, tracking_ref=?, status_date=?,
           listing_title=?, listing_description=?, has_photos=?,
           pending_payment_date=?, reduced_at=?, paid_date=?,
           return_tracking_ref=?, return_shipping_cost=?, updated_at=datetime('now'),
           version=version+1 WHERE id=?""",
        (
            new_ss, merged["tracking_ref"], merged["status_date"], merged["listing_title"],
            merged["listing_description"], merged["has_photos"], pending_payment_date, reduced_at,
            merged["paid_date"], merged["return_tracking_ref"], merged["return_shipping_cost"], item_id,
        ),
    )
    log_activity(db, item_id, f"Advanced to {ps} / {new_ss}")
    db.commit()
    return _item_response(db, item_id)


@items_bp.route("/<int:item_id>/log", methods=["GET"])
def get_item_log(item_id):
    rows = get_db().execute(
        "SELECT * FROM activity_log WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT 50", (item_id,)
    ).fetchall()
    return jsonify([dict(r) for r in rows])


@items_bp.route("/<int:item_id>/log", methods=["POST"])
def add_item_log(item_id):
    db = get_db()
    if not _get_live(db, item_id):
        return jsonify({"error": "Not found"}), 404
    note = str((request.get_json(silent=True) or {}).get("note") or "").strip()
    if not note:
        return jsonify({"error": "Empty note"}), 400
    log_activity(db, item_id, note)
    db.commit()
    return jsonify({"ok": True})


@items_bp.route("/<int:item_id>/prices", methods=["GET"])
def get_price_history(item_id):
    rows = get_db().execute(
        "SELECT * FROM price_history WHERE item_id = ? ORDER BY recorded_at DESC, id DESC", (item_id,)
    ).fetchall()
    return jsonify([dict(r) for r in rows])


@items_bp.route("/<int:item_id>/sales", methods=["GET"])
def get_sale_history(item_id):
    rows = get_db().execute(
        "SELECT * FROM sale_history WHERE item_id = ? ORDER BY ended_at DESC, id DESC", (item_id,)
    ).fetchall()
    return jsonify([dict(r) for r in rows])


@items_bp.route("/<int:item_id>/sales/<int:sale_id>", methods=["PUT"])
def update_sale_return_shipping_cost(item_id, sale_id):
    d = request.get_json(silent=True) or {}
    try:
        cost = float(d["return_shipping_cost"])
    except (KeyError, TypeError, ValueError):
        return jsonify({"error": "return_shipping_cost must be a number"}), 400
    db = get_db()
    if not db.execute("SELECT 1 FROM sale_history WHERE id = ? AND item_id = ?", (sale_id, item_id)).fetchone():
        return jsonify({"error": "Not found"}), 404
    db.execute("UPDATE sale_history SET return_shipping_cost=? WHERE id=?", (cost, sale_id))
    db.commit()
    row = db.execute("SELECT * FROM sale_history WHERE id = ?", (sale_id,)).fetchone()
    return jsonify({"sale": dict(row)})


@items_bp.route("/batch", methods=["POST"])
def batch_update():
    """Apply the same field changes to several items (e.g. Mark packed)."""
    d = request.get_json(silent=True) or {}
    ids = [i for i in d.get("ids", []) if isinstance(i, int)]
    updates = {k: v for k, v in (d.get("updates") or {}).items() if k in EDITABLE_ITEM_COLUMNS}
    error = validate_numeric_fields(updates)
    if error:
        return jsonify({"error": error}), 400
    if not updates:
        return jsonify({"ok": True, "count": 0})
    sets, vals = [], []
    for k, v in updates.items():
        sets.append(f"{k}=?")
        if k == "listed_on":
            vals.append(json.dumps(v or []))
        elif k in BOOLEAN_COLUMNS:
            vals.append(1 if v else 0)
        else:
            vals.append(v)
    db = get_db()
    for item_id in ids:
        db.execute(
            f"UPDATE items SET {', '.join(sets)}, updated_at=datetime('now') WHERE id=? AND deleted_at=''",
            (*vals, item_id),
        )
        if "primary_status" in updates or "sub_status" in updates:
            log_activity(db, item_id, f"Batch update: {updates.get('primary_status', '')} / {updates.get('sub_status', '')}")
    db.commit()
    return jsonify({"ok": True, "count": len(ids)})
