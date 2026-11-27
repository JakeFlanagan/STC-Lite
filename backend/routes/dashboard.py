"""Dashboard stats and the per-platform comparison.

Everything is recomputed per request. A single seller's inventory is small
enough that this stays fast without any caching.
"""

from datetime import datetime, timedelta

from flask import Blueprint, jsonify

from backend.db import get_all_settings, get_db, row_to_dict

dashboard_bp = Blueprint("dashboard", __name__, url_prefix="/api")

PUBLISHED = ("Active", "Reduced", "Relisted")


def profit(i):
    return (i["sale_price"] or 0) - (i["cost_price"] or 0) - (i["fees"] or 0) - (i["shipping_cost"] or 0) - (i["return_shipping_cost"] or 0)


def unreimbursed_loss(items, platform=None):
    """Lost or damaged items where what you refunded is more than the
    platform paid back, each with its net_loss."""
    losses = []
    for i in items:
        if platform is not None and i["sold_on"] != platform:
            continue
        lost = (i["primary_status"] == "Refund" and i["sub_status"] in ("Item lost", "Item damaged")) or (
            i["primary_status"] == "Return" and i["sub_status"] == "Lost in transit"
        )
        if not lost:
            continue
        covered = i["reimbursed_amount"] if i["reimbursed"] else 0
        net_loss = (i["sale_price"] or 0) - (covered or 0)
        if net_loss > 0:
            losses.append({**i, "net_loss": net_loss})
    return losses


def listing_anchor_date(item):
    """What a listing's age is measured from: the last price reduction if
    there was one, else the earliest platform listing date, else creation."""
    if item["sub_status"] == "Reduced" and item["reduced_at"]:
        return item["reduced_at"]
    dates = [p["date"] for p in (item["listed_on"] or []) if p.get("date")]
    return min(dates) if dates else item["created_at"]


def due_deadline(status_date):
    """A date-only due date means "some time that day", so it isn't passed
    until the next day starts. A date with a time is exact."""
    if not status_date:
        return None
    try:
        if len(status_date) <= 10:
            return datetime.strptime(status_date, "%Y-%m-%d") + timedelta(days=1)
        return datetime.strptime(status_date[:19].replace("T", " "), "%Y-%m-%d %H:%M" if len(status_date) <= 16 else "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def _days_since(date_str, now):
    try:
        return (now - datetime.fromisoformat(date_str)).days
    except (TypeError, ValueError):
        return 0


@dashboard_bp.route("/stats", methods=["GET"])
def get_stats():
    db = get_db()
    items = [row_to_dict(r) for r in db.execute("SELECT * FROM items WHERE deleted_at = ''")]
    settings = get_all_settings(db)
    deadstock_days = settings.get("deadstock_days", 14)
    deadstock_enabled = settings.get("deadstock_enabled", True)
    now = datetime.now()

    paid = [i for i in items if i["primary_status"] == "Sold" and i["sub_status"] == "Paid"]
    pending = [i for i in items if i["primary_status"] == "Sold" and i["sub_status"] == "Pending payment"]
    listed = [i for i in items if i["primary_status"] == "List" and i["sub_status"] in PUBLISHED]
    not_listed = [i for i in items if i["primary_status"] == "List" and i["sub_status"] in ("Draft", "Ready to list")]
    sold_active = [i for i in items if i["primary_status"] == "Sold" and i["sub_status"] != "Paid"]
    refunded = [i for i in items if i["primary_status"] == "Refund"]
    returns = [i for i in items if i["primary_status"] == "Return"]
    returns_in_progress = [i for i in returns if i["sub_status"] in ("Label sent", "In transit")]

    listed_items = []
    for i in listed:
        days = _days_since(listing_anchor_date(i), now)
        listed_items.append({**i, "days_listed": days, "is_stale": bool(deadstock_enabled and days >= deadstock_days)})
    listed_items.sort(key=lambda x: (-x["days_listed"], -(x["sale_price"] or 0)))
    stale = [i for i in listed_items if i["is_stale"]]

    overdue, overdue_returns, upcoming = [], [], []
    for i in pending:
        due = due_deadline(i["status_date"])
        if due:
            if now > due:
                overdue.append(i)
            upcoming.append({**i, "kind": "payment", "due_at": due.strftime("%Y-%m-%d %H:%M:%S"), "overdue": now > due})
    for i in returns_in_progress:
        due = due_deadline(i["status_date"])
        if due:
            if now > due:
                overdue_returns.append(i)
            upcoming.append({**i, "kind": "return", "due_at": due.strftime("%Y-%m-%d %H:%M:%S"), "overdue": now > due})
    upcoming.sort(key=lambda x: x["due_at"])

    monthly = {}
    for i in paid:
        if not i["paid_date"]:
            continue
        month = i["paid_date"][:7]
        b = monthly.setdefault(month, {"month": month, "revenue": 0, "profit": 0, "count": 0})
        b["revenue"] += i["sale_price"] or 0
        b["profit"] += profit(i)
        b["count"] += 1

    losses = unreimbursed_loss(items)

    return jsonify({
        "total_items": len(items),
        "paid_total": sum(i["sale_price"] or 0 for i in paid),
        "paid_profit": sum(profit(i) for i in paid),
        "paid_count": len(paid),
        "pending_total": sum(i["sale_price"] or 0 for i in pending),
        "pending_count": len(pending),
        "listed_total": sum(i["sale_price"] or 0 for i in listed),
        "listed_count": len(listed),
        "sold_active_count": len(sold_active),
        "refunded_count": len(refunded),
        "not_listed_count": len(not_listed),
        "return_count": len(returns),
        "stale_items": stale,
        "overdue_payments": overdue,
        "overdue_returns": overdue_returns,
        "reimbursed_total": sum(i["reimbursed_amount"] or 0 for i in refunded if i["reimbursed"]),
        "unreimbursed_losses": losses,
        "unreimbursed_total": sum(x["net_loss"] for x in losses),
        "monthly_trend": sorted(monthly.values(), key=lambda x: x["month"]),
        "upcoming_deadlines": upcoming,
        "listed_items": listed_items,
        "needs_description": [i for i in not_listed if i["sub_status"] == "Draft" and not (i["listing_description"] or "").strip()],
        "needs_photos": [i for i in not_listed + listed if not i["has_photos"]],
        "needs_packing": [i for i in listed if not i["packed"]],
    })


@dashboard_bp.route("/platforms", methods=["GET"])
def get_platform_comparison():
    db = get_db()
    items = [row_to_dict(r) for r in db.execute("SELECT * FROM items WHERE deleted_at = ''")]
    platform_fees = get_all_settings(db).get("platform_fees", {})

    sold_at_by_item = {
        r["item_id"]: r["sold_at"]
        for r in db.execute(
            "SELECT item_id, MIN(created_at) AS sold_at FROM activity_log WHERE note LIKE 'Status: Sold%' GROUP BY item_id"
        )
    }
    prices_by_item = {}
    for r in db.execute("SELECT item_id, price FROM price_history ORDER BY item_id, recorded_at, id"):
        prices_by_item.setdefault(r["item_id"], []).append(r["price"])

    result = []
    for plat in sorted({i["sold_on"] for i in items if i["sold_on"]} | set(platform_fees)):
        sold = [i for i in items if i["sold_on"] == plat]
        paid = [i for i in sold if i["sub_status"] == "Paid"]
        refunds = [i for i in sold if i["primary_status"] == "Refund"]
        returns = [i for i in sold if i["primary_status"] == "Return"]
        still_listed = [
            i for i in items
            if i["primary_status"] == "List" and i["sub_status"] in PUBLISHED
            and any(p.get("platform") == plat for p in (i["listed_on"] or []))
        ]

        days_to_sell = []
        for i in sold:
            sold_at = sold_at_by_item.get(i["id"])
            if sold_at:
                try:
                    days_to_sell.append((datetime.fromisoformat(sold_at) - datetime.fromisoformat(i["created_at"])).days)
                except ValueError:
                    pass

        discounts = []
        for i in paid:
            history = prices_by_item.get(i["id"], [])
            final = i["sale_price"] or 0
            if len(history) >= 2 and history[0] > 0 and final < history[0]:
                discounts.append((history[0] - final) / history[0] * 100)

        pool = len(paid) + len(still_listed)
        result.append({
            "platform": plat,
            "revenue": sum(i["sale_price"] or 0 for i in paid),
            "profit": sum(profit(i) for i in paid),
            "sold_count": len(sold),
            "paid_count": len(paid),
            "listed_count": len(still_listed),
            "return_count": len(returns),
            "refund_count": len(refunds),
            "avg_days_to_sell": round(sum(days_to_sell) / len(days_to_sell), 1) if days_to_sell else None,
            "avg_discount_percent": round(sum(discounts) / len(discounts), 1) if discounts else None,
            "sell_through_rate": round(len(paid) / pool * 100, 1) if pool else None,
            "fee_percent": platform_fees.get(plat, {}).get("percent"),
            "value_lost": sum(x["net_loss"] for x in unreimbursed_loss(items, platform=plat)),
        })
    return jsonify(result)
