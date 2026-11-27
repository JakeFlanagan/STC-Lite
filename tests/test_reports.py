from datetime import datetime, timedelta

from backend.routes.dashboard import due_deadline
from backend.routes.tax import uk_tax_quarter


def test_uk_tax_quarter_boundaries():
    assert uk_tax_quarter("2026-04-05") == ("2025/26", "Q4")
    assert uk_tax_quarter("2026-04-06") == ("2026/27", "Q1")
    assert uk_tax_quarter("2026-07-06") == ("2026/27", "Q2")
    assert uk_tax_quarter("2026-10-05") == ("2026/27", "Q2")
    assert uk_tax_quarter("2027-01-06") == ("2026/27", "Q4")
    assert uk_tax_quarter("") is None


def test_due_deadline_date_only_means_end_of_day():
    assert due_deadline("2026-01-10") == datetime(2026, 1, 11)
    assert due_deadline("2026-01-10 14:30:00") == datetime(2026, 1, 10, 14, 30)
    assert due_deadline("2026-01-10 14:30") == datetime(2026, 1, 10, 14, 30)
    assert due_deadline("nonsense") is None


def test_stats_flags_stale_overdue_and_losses(client, make_item):
    old = (datetime.now() - timedelta(days=30)).strftime("%Y-%m-%d")
    make_item(name="Old lamp", sub_status="Active", sale_price=20, listed_on=[{"platform": "eBay", "url": "", "date": old}])
    make_item(name="Owed", primary_status="Sold", sub_status="Pending payment", buyer_name="x", sale_price=50, status_date="2020-01-01")
    make_item(name="Smashed", primary_status="Refund", sub_status="Item damaged", sale_price=30, reimbursed=True, reimbursed_amount=10, sold_on="Vinted")
    make_item(name="Sold", primary_status="Sold", sub_status="Paid", sale_price=100, cost_price=40, paid_date="2026-05-01")
    s = client.get("/api/stats").get_json()
    assert [i["name"] for i in s["stale_items"]] == ["Old lamp"]
    assert [i["name"] for i in s["overdue_payments"]] == ["Owed"]
    assert s["upcoming_deadlines"][0]["overdue"] is True
    assert s["unreimbursed_total"] == 20
    assert s["paid_profit"] == 60
    assert s["monthly_trend"] == [{"month": "2026-05", "revenue": 100, "profit": 60, "count": 1}]
    assert {i["name"] for i in s["needs_photos"]} == {"Old lamp"}


def test_stale_alert_can_be_switched_off(client, make_item):
    old = (datetime.now() - timedelta(days=30)).strftime("%Y-%m-%d")
    make_item(sub_status="Active", listed_on=[{"platform": "eBay", "url": "", "date": old}])
    client.put("/api/settings", json={"deadstock_enabled": False})
    assert client.get("/api/stats").get_json()["stale_items"] == []


def test_platform_comparison(client, make_item):
    item = make_item(name="Card", sale_price=50, listed_on=[{"platform": "Vinted", "url": "", "date": "2026-01-01"}], sub_status="Active")
    client.put(f"/api/items/{item['id']}", json={**item, "sale_price": 40})
    client.put(f"/api/items/{item['id']}", json={**item, "sale_price": 40, "primary_status": "Sold", "sub_status": "Paid",
                                                 "buyer_name": "b", "sold_on": "Vinted", "paid_date": "2026-02-01"})
    rows = {r["platform"]: r for r in client.get("/api/platforms").get_json()}
    v = rows["Vinted"]
    assert v["paid_count"] == 1 and v["revenue"] == 40
    assert v["avg_discount_percent"] == 20.0
    assert v["sell_through_rate"] == 100.0
    assert v["avg_days_to_sell"] == 0


def test_tax_totals_include_expenses_and_return_postage(client, make_item):
    make_item(name="A", primary_status="Sold", sub_status="Paid", sale_price=100, cost_price=30, fees=5, shipping_cost=3, paid_date="2026-05-01")
    make_item(name="B", primary_status="Return", sub_status="Label sent", return_shipping_cost=4, status_date="2026-05-10")
    client.post("/api/expenses", json={"description": "Boxes", "amount": 12, "expense_date": "2026-05-02"})
    t = client.get("/api/tax?from=2026-04-06&to=2027-04-05").get_json()
    assert t["totals"]["profit"] == 100 - 30 - 5 - 3 - 12 - 4
    assert t["quarterly_trend"][0]["quarter"] == "Q1"
    assert t["quarterly_trend"][0]["profit"] == t["totals"]["profit"]
    assert client.get("/api/tax?from=2026-06-01").get_json()["totals"]["count"] == 0
    csv = client.get("/api/tax/csv").get_data(as_text=True)
    assert csv.splitlines()[1].startswith("A,,100.00,30.00,5.00,3.00")


def test_expense_and_template_crud(client):
    e = client.post("/api/expenses", json={"description": "Tape", "amount": "2.5"}).get_json()
    assert e["amount"] == 2.5
    assert client.post("/api/expenses", json={"amount": "x"}).status_code == 400
    assert client.put(f"/api/expenses/{e['id']}", json={"amount": 3}).get_json()["amount"] == 3
    client.delete(f"/api/expenses/{e['id']}")
    assert client.get("/api/expenses").get_json() == []

    assert client.post("/api/templates", json={"category": "", "text": "x"}).status_code == 400
    t = client.post("/api/templates", json={"category": "Games", "text": "Tested, works."}).get_json()
    assert client.put(f"/api/templates/{t['id']}", json={"category": "Retro", "text": "y"}).get_json()["category"] == "Retro"
    client.delete(f"/api/templates/{t['id']}")
    assert client.get("/api/templates").get_json() == []


def test_settings_pin_ebay_and_vinted_fees(client):
    s = client.put("/api/settings", json={
        "account_type": "business",
        "platform_fees": {"eBay": {"percent": 1, "fixed": 1}, "Vinted": {"percent": 9, "fixed": 9}, "Depop": {"percent": 10, "fixed": 0}},
        "not_a_setting": 1,
    }).get_json()
    assert s["platform_fees"]["eBay"]["percent"] == 12.8
    assert s["platform_fees"]["Vinted"]["percent"] == 0
    assert s["platform_fees"]["Depop"]["percent"] == 10
    assert "not_a_setting" not in s
    s = client.put("/api/settings", json={"account_type": "personal"}).get_json()
    assert s["platform_fees"]["eBay"]["percent"] == 0
    assert client.put("/api/settings", json={"account_type": "pirate"}).status_code == 400
