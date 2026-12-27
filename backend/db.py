"""Database files, schema and the per-request connection.

Every "database" is one standalone SQLite file in DATA_DIR/databases/.
Exactly one is active at a time (its name is kept in DATA_DIR/.active_db)
and every request reads and writes that one. The schema is the same one
Sole-Trader Companion uses, so a .db file from either app opens in the
other without conversion.
"""

import json
import os
import sqlite3
from pathlib import Path

from flask import g

SCHEMA = """
CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    primary_status TEXT NOT NULL DEFAULT 'List',
    sub_status TEXT NOT NULL DEFAULT 'Draft',
    listed_on TEXT NOT NULL DEFAULT '[]',
    sold_on TEXT NOT NULL DEFAULT '',
    buyer_name TEXT NOT NULL DEFAULT '',
    cost_price REAL NOT NULL DEFAULT 0,
    sale_price REAL NOT NULL DEFAULT 0,
    fees REAL NOT NULL DEFAULT 0,
    shipping_cost REAL NOT NULL DEFAULT 0,
    shipping_method TEXT NOT NULL DEFAULT '',
    packed INTEGER NOT NULL DEFAULT 0,
    has_photos INTEGER NOT NULL DEFAULT 0,
    tracking_ref TEXT NOT NULL DEFAULT '',
    return_tracking_ref TEXT NOT NULL DEFAULT '',
    return_shipping_method TEXT NOT NULL DEFAULT '',
    return_shipping_cost REAL NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT '',
    status_date TEXT NOT NULL DEFAULT '',
    paid_date TEXT NOT NULL DEFAULT '',
    pending_payment_date TEXT NOT NULL DEFAULT '',
    reduced_at TEXT NOT NULL DEFAULT '',
    reimbursed INTEGER NOT NULL DEFAULT 0,
    reimbursed_amount REAL NOT NULL DEFAULT 0,
    refund_amount REAL NOT NULL DEFAULT 0,
    listing_title TEXT NOT NULL DEFAULT '',
    listing_description TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    notes TEXT NOT NULL DEFAULT '',
    relisted_count INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS price_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    price REAL NOT NULL,
    recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS sale_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL,
    sold_on TEXT NOT NULL DEFAULT '',
    buyer_name TEXT NOT NULL DEFAULT '',
    sale_price REAL NOT NULL DEFAULT 0,
    fees REAL NOT NULL DEFAULT 0,
    shipping_cost REAL NOT NULL DEFAULT 0,
    shipping_method TEXT NOT NULL DEFAULT '',
    tracking_ref TEXT NOT NULL DEFAULT '',
    paid_date TEXT NOT NULL DEFAULT '',
    refund_amount REAL NOT NULL DEFAULT 0,
    reimbursed INTEGER NOT NULL DEFAULT 0,
    reimbursed_amount REAL NOT NULL DEFAULT 0,
    return_shipping_cost REAL NOT NULL DEFAULT 0,
    ended_status TEXT NOT NULL DEFAULT '',
    ended_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    amount REAL NOT NULL DEFAULT 0,
    expense_date TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    version INTEGER NOT NULL DEFAULT 1
);
"""

INDEXES = """
CREATE INDEX IF NOT EXISTS idx_price_history_item_id ON price_history(item_id);
CREATE INDEX IF NOT EXISTS idx_activity_log_item_id ON activity_log(item_id);
CREATE INDEX IF NOT EXISTS idx_sale_history_item_id ON sale_history(item_id);
CREATE INDEX IF NOT EXISTS idx_items_primary_status ON items(primary_status);
CREATE INDEX IF NOT EXISTS idx_items_sub_status ON items(sub_status);
CREATE INDEX IF NOT EXISTS idx_items_sold_on ON items(sold_on);
CREATE INDEX IF NOT EXISTS idx_items_paid_date ON items(paid_date);
CREATE INDEX IF NOT EXISTS idx_expenses_expense_date ON expenses(expense_date);
"""

SQLITE_HEADER = b"SQLite format 3\x00"
DEFAULT_DB_NAME = "personal"

# eBay's seller fee depends on the account type: private sellers pay
# nothing (the buyer pays a protection fee instead), business sellers pay
# the Final Value Fee. Settings locks eBay's fee fields to these.
ACCOUNT_TYPE_EBAY_FEE = {
    "personal": {"percent": 0, "fixed": 0},
    "business": {"percent": 12.8, "fixed": 0.40},
}


def default_settings():
    return {
        "account_type": "personal",
        "platform_fees": {
            "Vinted": {"percent": 0, "fixed": 0, "note": "Vinted charges no seller fee - you keep 100% of the sale price."},
            "eBay": {"percent": 0, "fixed": 0, "note": "Private sellers pay nothing - eBay charges the buyer instead. Business sellers pay a Final Value Fee (12.8% + £0.40 over £10)."},
            "Facebook": {"percent": 0, "fixed": 0, "note": "No seller fees on most categories."},
        },
        "shipping_rates": {
            "Royal Mail": {
                "Large Letter 0-100g 2nd": 1.55,
                "Large Letter 0-100g 1st": 3.30,
                "Large Letter 101-250g 2nd": 1.90,
                "Large Letter 101-250g 1st": 3.60,
                "Small Parcel 0-2kg 2nd": 4.25,
                "Small Parcel 0-2kg 1st": 5.45,
                "Medium Parcel 0-2kg 2nd": 6.95,
                "Medium Parcel 0-2kg 1st": 8.05,
                "Medium Parcel 2-5kg 2nd": 8.75,
                "Medium Parcel 2-5kg 1st": 10.05,
                "Tracked 48 Small Parcel": 6.05,
                "Tracked 24 Small Parcel": 7.30,
                "Tracked 48 Medium 2-10kg": 8.85,
                "Tracked 24 Medium 2-10kg": 9.85,
            },
            "Evri": {
                "Postable <1kg (ParcelShop)": 2.70,
                "0-1kg (ParcelShop)": 3.29,
                "1-2kg (ParcelShop)": 3.29,
                "2-5kg (ParcelShop)": 3.29,
                "5-10kg (ParcelShop)": 5.39,
                "10-15kg (ParcelShop)": 7.29,
                "Next Day 0-1kg": 3.99,
                "Next Day 1-2kg": 3.99,
                "Next Day 2-5kg": 5.09,
            },
            "InPost": {
                "Small (Locker to Locker)": 1.99,
                "Medium (Locker to Locker)": 2.59,
                "Large (Locker to Locker)": 3.99,
                "Small (to Home)": 2.89,
                "Medium (to Home)": 3.99,
                "Large (to Home)": 5.99,
            },
            "DHL": {
                "Small Parcel": 5.49,
                "Medium Parcel": 7.99,
                "Large Parcel": 12.99,
            },
        },
        "currency_symbol": "£",
        "deadstock_days": 14,
        "deadstock_enabled": True,
        "price_check_links": [
            {"label": "Vinted", "url": "https://www.vinted.co.uk/catalog?search_text={query}"},
            {"label": "eBay sold listings", "url": "https://www.ebay.co.uk/sch/i.html?_nkw={query}&LH_Sold=1&LH_Complete=1"},
        ],
    }


def data_dir():
    default = Path(__file__).resolve().parent.parent / "data"
    path = Path(os.environ.get("STC_DATA_DIR", default))
    path.mkdir(parents=True, exist_ok=True)
    return path


def db_dir():
    path = data_dir() / "databases"
    path.mkdir(parents=True, exist_ok=True)
    return path


def backup_dir(name):
    path = data_dir() / "backups" / name
    path.mkdir(parents=True, exist_ok=True)
    return path


def is_valid_db_name(name):
    # Names become filenames, so only letters, digits and underscores get
    # through. That is what keeps "../" out of every path built from one.
    return bool(name) and len(name) <= 64 and name.replace("_", "").isalnum()


def normalise_db_name(raw):
    return (raw or "").strip().lower().replace(" ", "_").replace("-", "_")


def db_path(name):
    return db_dir() / f"{name}.db"


def list_db_names():
    return sorted(p.stem for p in db_dir().glob("*.db"))


def get_active_db_name():
    state = data_dir() / ".active_db"
    if state.exists():
        name = state.read_text().strip()
        if is_valid_db_name(name) and db_path(name).exists():
            return name
    names = list_db_names()
    if names:
        set_active_db(names[0])
        return names[0]
    create_database(DEFAULT_DB_NAME)
    return DEFAULT_DB_NAME


def set_active_db(name):
    (data_dir() / ".active_db").write_text(name)


def _expected_columns():
    mem = sqlite3.connect(":memory:")
    mem.executescript(SCHEMA)
    tables = [r[0] for r in mem.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
    result = {t: mem.execute(f"PRAGMA table_info({t})").fetchall() for t in tables}
    mem.close()
    return result


_EXPECTED = _expected_columns()
_checked_files = set()


def ensure_schema(conn):
    """Bring an older database file up to the current schema: create any
    missing table or index, and add any column a table is missing with the
    same type and default a fresh database would have."""
    conn.executescript(SCHEMA)
    for table, columns in _EXPECTED.items():
        have = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
        for _cid, col, ctype, notnull, default, _pk in columns:
            if col in have:
                continue
            # SQLite won't ADD COLUMN with a non-constant default, so the
            # datetime('now') timestamp columns fall back to an empty string.
            if default and "(" in default:
                default = "''"
            clause = f"ALTER TABLE {table} ADD COLUMN {col} {ctype}"
            if notnull:
                clause += f" NOT NULL DEFAULT {default if default is not None else repr('')}"
            elif default is not None:
                clause += f" DEFAULT {default}"
            conn.execute(clause)
    conn.executescript(INDEXES)
    conn.commit()


def connect(path):
    conn = sqlite3.connect(str(path), timeout=5)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 5000")
    key = str(path)
    if key not in _checked_files:
        ensure_schema(conn)
        _checked_files.add(key)
    return conn


def create_database(name):
    path = db_path(name)
    conn = sqlite3.connect(str(path))
    conn.executescript(SCHEMA + INDEXES)
    for k, v in default_settings().items():
        conn.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, json.dumps(v)))
    conn.commit()
    conn.close()
    set_active_db(name)


def forget_file(path):
    _checked_files.discard(str(path))


def get_db():
    if "db" not in g:
        g.db = connect(db_path(get_active_db_name()))
    return g.db


def close_db(_exc=None):
    # Closing without a commit rolls back, so a route that raised mid-write
    # can never leave the file locked for the next request.
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


def get_all_settings(conn):
    settings = {}
    for r in conn.execute("SELECT key, value FROM settings WHERE key != '_version'"):
        try:
            settings[r["key"]] = json.loads(r["value"])
        except (json.JSONDecodeError, TypeError):
            settings[r["key"]] = r["value"]
    for k, v in default_settings().items():
        settings.setdefault(k, v)
    return settings


def row_to_dict(row):
    d = dict(row)
    if isinstance(d.get("listed_on"), str):
        try:
            d["listed_on"] = json.loads(d["listed_on"])
        except (json.JSONDecodeError, TypeError):
            d["listed_on"] = []
    return d
