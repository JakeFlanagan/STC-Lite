"""Tax summary and CSV export.

Only Sold / Paid items with a paid_date count: money that has actually
landed, dated by when the platform released it.
"""

import csv
import io
from datetime import date, datetime

from flask import Blueprint, jsonify, request

from backend.db import get_db, row_to_dict

tax_bp = Blueprint("tax", __name__, url_prefix="/api/tax")


def uk_tax_quarter(date_str):
    """(tax_year, quarter) for a date, using the 6 April tax year split into
    quarters starting on the 6th of Apr/Jul/Oct/Jan. A running-total view,
    not an official filing boundary."""
    if not date_str:
        return None
    try:
        d = datetime.strptime(date_str[:10], "%Y-%m-%d").date()
    except ValueError:
        return None
    start = d.year if (d.month, d.day) >= (4, 6) else d.year - 1
    quarter = "Q1"
    for bound, label in ((date(start, 7, 6), "Q2"), (date(start, 10, 6), "Q3"), (date(start + 1, 1, 6), "Q4")):
        if d >= bound:
            quarter = label
    return f"{start}/{str(start + 1)[-2:]}", quarter


def _range(column, from_date, to_date):
    clause, params = "", []
    if from_date:
        clause += f" AND {column} >= ?"
        params.append(from_date)
    if to_date:
        clause += f" AND {column} <= ?"
        # paid/expense dates are plain dates, but return dates and archive
        # timestamps can carry a time, so the end bound covers the whole day
        params.append(to_date + " 23:59:59" if len(to_date) == 10 else to_date)
    return clause, params


def _paid_items(db, from_date, to_date):
    clause, params = _range("paid_date", from_date, to_date)
    return [row_to_dict(r) for r in db.execute(
        "SELECT * FROM items WHERE deleted_at = '' AND primary_status='Sold' AND sub_status='Paid' "
        f"AND paid_date != ''{clause} ORDER BY paid_date ASC", params)]


@tax_bp.route("", methods=["GET"])
def get_tax():
    db = get_db()
    from_date = request.args.get("from", "")
    to_date = request.args.get("to", "")

    items = _paid_items(db, from_date, to_date)
    unaccounted = [row_to_dict(r) for r in db.execute(
        "SELECT * FROM items WHERE deleted_at = '' AND primary_status='Sold' AND sub_status='Paid' "
        "AND (paid_date IS NULL OR paid_date = '') ORDER BY id DESC")]

    clause, params = _range("expense_date", from_date, to_date)
    expenses = [dict(r) for r in db.execute(f"SELECT * FROM expenses WHERE 1=1{clause} ORDER BY expense_date ASC", params)]

    clause, params = _range("status_date", from_date, to_date)
    rs_current = [dict(r) for r in db.execute(
        f"SELECT return_shipping_cost AS cost, status_date AS at FROM items WHERE deleted_at = '' AND return_shipping_cost > 0{clause}",
        params)]
    clause, params = _range("sh.ended_at", from_date, to_date)
    rs_archived = [dict(r) for r in db.execute(
        "SELECT sh.return_shipping_cost AS cost, sh.ended_at AS at FROM sale_history sh JOIN items i ON sh.item_id = i.id "
        f"WHERE i.deleted_at = '' AND sh.return_shipping_cost > 0{clause}", params)]

    expenses_total = sum(e["amount"] or 0 for e in expenses)
    return_shipping_total = sum(r["cost"] or 0 for r in rs_current + rs_archived)
    revenue = sum(i["sale_price"] or 0 for i in items)
    costs = sum(i["cost_price"] or 0 for i in items)
    fees = sum(i["fees"] or 0 for i in items)
    shipping = sum(i["shipping_cost"] or 0 for i in items)

    quarterly = {}

    def bucket(key):
        return quarterly.setdefault(key, {
            "tax_year": key[0], "quarter": key[1], "revenue": 0, "costs": 0, "fees": 0, "shipping": 0,
            "expenses_total": 0, "return_shipping_total": 0, "count": 0,
        })

    for i in items:
        key = uk_tax_quarter(i["paid_date"])
        if key:
            b = bucket(key)
            b["revenue"] += i["sale_price"] or 0
            b["costs"] += i["cost_price"] or 0
            b["fees"] += i["fees"] or 0
            b["shipping"] += i["shipping_cost"] or 0
            b["count"] += 1
    for e in expenses:
        key = uk_tax_quarter(e["expense_date"])
        if key:
            bucket(key)["expenses_total"] += e["amount"] or 0
    for r in rs_current + rs_archived:
        key = uk_tax_quarter(r["at"])
        if key:
            bucket(key)["return_shipping_total"] += r["cost"] or 0

    trend = sorted(quarterly.values(), key=lambda b: (b["tax_year"], b["quarter"]))
    for b in trend:
        b["profit"] = b["revenue"] - b["costs"] - b["fees"] - b["shipping"] - b["expenses_total"] - b["return_shipping_total"]

    return jsonify({
        "items": items,
        "expenses": expenses,
        "unaccounted": unaccounted,
        "quarterly_trend": trend,
        "totals": {
            "revenue": revenue,
            "costs": costs,
            "fees": fees,
            "shipping": shipping,
            "expenses_total": expenses_total,
            "return_shipping_total": return_shipping_total,
            "profit": revenue - costs - fees - shipping - expenses_total - return_shipping_total,
            "count": len(items),
        },
    })


@tax_bp.route("/csv", methods=["GET"])
def export_tax_csv():
    items = _paid_items(get_db(), request.args.get("from", ""), request.args.get("to", ""))
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["Item", "Platform", "Sale Price", "Cost Price", "Fees", "Shipping", "Return Shipping", "Profit", "Paid Date"])
    for r in items:
        p = (r["sale_price"] or 0) - (r["cost_price"] or 0) - (r["fees"] or 0) - (r["shipping_cost"] or 0) - (r["return_shipping_cost"] or 0)
        writer.writerow([
            r["name"], r["sold_on"], f"{r['sale_price']:.2f}", f"{r['cost_price']:.2f}", f"{r['fees']:.2f}",
            f"{r['shipping_cost']:.2f}", f"{r['return_shipping_cost']:.2f}", f"{p:.2f}", r["paid_date"],
        ])
    return buf.getvalue(), 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": "attachment; filename=tax_export.csv",
    }
