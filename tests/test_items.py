def test_create_requires_name(client):
    resp = client.post("/api/items", json={"name": "  "})
    assert resp.status_code == 400


def test_create_rejects_unknown_status(client):
    resp = client.post("/api/items", json={"name": "x", "primary_status": "Sold", "sub_status": "Draft"})
    assert resp.status_code == 400


def test_create_records_price_and_log_and_warns_on_duplicate(client, make_item):
    item = make_item(name="Xbox", sale_price="120")
    assert item["sale_price"] == 120.0
    assert client.get(f"/api/items/{item['id']}/prices").get_json()[0]["price"] == 120.0
    assert client.get(f"/api/items/{item['id']}/log").get_json()[0]["note"] == "Item created"
    dup = client.post("/api/items", json={"name": "xbox"}).get_json()
    assert dup["warning"].startswith("Similar item exists")


def test_non_numeric_price_is_rejected(client):
    resp = client.post("/api/items", json={"name": "x", "sale_price": "lots"})
    assert resp.status_code == 400


def test_entering_sold_requires_buyer(client, make_item):
    item = make_item()
    resp = client.put(f"/api/items/{item['id']}", json={**item, "primary_status": "Sold", "sub_status": "Needs Shipping"})
    assert resp.status_code == 400
    assert [f["field"] for f in resp.get_json()["missing_fields"]] == ["buyer_name"]
    ok = client.put(f"/api/items/{item['id']}", json={**item, "primary_status": "Sold", "sub_status": "Needs Shipping", "buyer_name": "bob"})
    assert ok.status_code == 200
    log = [r["note"] for r in client.get(f"/api/items/{item['id']}/log").get_json()]
    assert "Status: Sold / Needs Shipping" in log


def test_partial_update_keeps_other_fields(client, make_item):
    item = make_item(notes="keep me", cost_price=5)
    client.put(f"/api/items/{item['id']}", json={"sale_price": 9})
    got = client.get(f"/api/items/{item['id']}").get_json()
    assert got["notes"] == "keep me" and got["cost_price"] == 5 and got["sale_price"] == 9


def test_advance_asks_for_missing_fields_then_moves(client, make_item):
    item = make_item(primary_status="Sold", sub_status="Needs Shipping", buyer_name="bob")
    resp = client.post(f"/api/items/{item['id']}/advance")
    assert resp.status_code == 409
    assert resp.get_json()["missing_fields"][0]["field"] == "tracking_ref"
    resp = client.post(f"/api/items/{item['id']}/advance", json={"tracking_ref": "RM123"})
    assert resp.get_json()["item"]["sub_status"] == "Shipped"
    assert resp.get_json()["item"]["tracking_ref"] == "RM123"


def test_advance_into_pending_and_paid(client, make_item):
    item = make_item(primary_status="Sold", sub_status="At collection point", buyer_name="b")
    r = client.post(f"/api/items/{item['id']}/advance", json={"status_date": "2026-01-10"}).get_json()["item"]
    assert r["sub_status"] == "Pending payment" and r["pending_payment_date"]
    r = client.post(f"/api/items/{item['id']}/advance", json={"paid_date": "2026-01-11"}).get_json()["item"]
    assert r["sub_status"] == "Paid" and r["paid_date"] == "2026-01-11"
    r = client.post(f"/api/items/{item['id']}/advance").get_json()["item"]
    assert r["sub_status"] == "Paid"


def test_relist_archives_sale_and_resets_fields(client, make_item):
    item = make_item(primary_status="Return", sub_status="Returned", sold_on="Vinted", buyer_name="amy",
                     sale_price=40, fees=1, tracking_ref="T1", return_shipping_cost=3)
    resp = client.put(f"/api/items/{item['id']}", json={**item, "primary_status": "List", "sub_status": "Relisted"})
    got = resp.get_json()["item"]
    assert got["relisted_count"] == 1
    assert got["buyer_name"] == "" and got["sale_price"] == 0 and got["return_shipping_cost"] == 0
    sales = client.get(f"/api/items/{item['id']}/sales").get_json()
    assert sales[0]["buyer_name"] == "amy" and sales[0]["ended_status"] == "Return / Returned"
    upd = client.put(f"/api/items/{item['id']}/sales/{sales[0]['id']}", json={"return_shipping_cost": 4.5})
    assert upd.get_json()["sale"]["return_shipping_cost"] == 4.5
    assert client.post(f"/api/items/{item['id']}/reset-relisted").get_json()["item"]["relisted_count"] == 0


def test_reduced_sets_reduced_at_and_relist_platforms_clears_it(client, make_item):
    item = make_item(sub_status="Active", listed_on=[{"platform": "eBay", "url": "", "date": "2020-01-01"}])
    got = client.put(f"/api/items/{item['id']}", json={**item, "sub_status": "Reduced"}).get_json()["item"]
    assert got["reduced_at"]
    got = client.post(f"/api/items/{item['id']}/relist-platforms").get_json()["item"]
    assert got["reduced_at"] == "" and got["listed_on"][0]["date"] != "2020-01-01"


def test_delete_and_undelete(client, make_item):
    item = make_item()
    client.delete(f"/api/items/{item['id']}")
    assert client.get("/api/items").get_json() == []
    client.post(f"/api/items/{item['id']}/undelete")
    assert len(client.get("/api/items").get_json()) == 1


def test_batch_only_touches_whitelisted_columns(client, make_item):
    a, b = make_item(name="a"), make_item(name="b")
    resp = client.post("/api/items/batch", json={"ids": [a["id"], b["id"]], "updates": {"packed": True, "id": 99, "evil; DROP": 1}})
    assert resp.get_json()["count"] == 2
    assert all(i["packed"] == 1 for i in client.get("/api/items").get_json())


def test_csv_import_skips_bad_rows(client):
    csv = "Name,Sale_Price,primary_status,sub_status\nLamp,12,List,Draft\n,5,,\nVase,abc,,\n"
    res = client.post("/api/items/import", json={"content": csv}).get_json()
    assert res["created"] == 1
    assert [s["row"] for s in res["skipped"]] == [3, 4]
    assert "Lamp" in client.get("/api/items/csv").get_data(as_text=True)


def test_activity_log_note(client, make_item):
    item = make_item()
    assert client.post(f"/api/items/{item['id']}/log", json={"note": " "}).status_code == 400
    client.post(f"/api/items/{item['id']}/log", json={"note": "called courier"})
    assert client.get(f"/api/items/{item['id']}/log").get_json()[0]["note"] == "called courier"


def test_paid_date_backfill(client, make_item):
    item = make_item(primary_status="Sold", sub_status="Paid", sale_price=10)
    assert client.get("/api/tax").get_json()["unaccounted"][0]["id"] == item["id"]
    client.post(f"/api/items/{item['id']}/paid-date", json={"paid_date": "2026-05-01"})
    tax = client.get("/api/tax").get_json()
    assert tax["unaccounted"] == [] and tax["totals"]["revenue"] == 10
