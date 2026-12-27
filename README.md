# Trading Companion Lite

A single-user version of Sole-Trader Companion for tracking second-hand
sales across Vinted, eBay and anywhere else. One small Flask app serves a
plain JavaScript front end, and every "database" is its own SQLite file.

<p>
  <img src="docs/dashboard.png" width="49%" alt="Dashboard">
  <img src="docs/inventory.png" width="49%" alt="Inventory">
</p>

It keeps the features of the original that matter to one seller:

- **Inventory** grouped by Listings, Sold, Returns and Refunds, with search,
  per-section sorting, archived items, batch "mark packed", CSV import and
  export.
- **The status pipeline**: List (Draft, Ready to list, Active, Reduced,
  Relisted), Sold (Needs Shipping through Paid), Return and Refund outcomes.
  One-click advance asks for whatever the next step needs (tracking number,
  payment due date, payment date and so on).
- **Item history**: price history, an activity log with your own notes, and
  past sales archived automatically when a sold or returned item is relisted.
- **Dashboard**: paid, pending and listed totals, upcoming payment and return
  deadlines, stale listings, a to-do list, unrecovered losses and monthly
  earnings.
- **Fee calculator** with each platform's seller fee, Vinted and eBay buyer
  protection, postage, and working backwards from a target payout or price.
- **Platform breakdown**: revenue, profit, sell-through, time to sell,
  average discount, returns and losses per platform.
- **Tax summary** by date range and UK tax-year quarter, net of expenses and
  return postage, with CSV export.
- **Expenses, listing templates, price-check links, delivery rates** and
  per-database settings.
- **Databases**: create, switch, delete, download and import `.db` files,
  plus a daily automatic backup (last 30 kept), manual backups and restore.
- **Optional PIN lock**.

Database files use the same schema as Sole-Trader Companion, so a `.db` from
either app opens in the other. Older files are upgraded in place the first
time they are opened.

## Running it

```bash
docker compose up -d
# http://localhost:5000
```

Data lives in `./data`:

```
data/
  databases/<name>.db     one file per database
  backups/<name>/*.db     daily, manual and pre-restore backups
  .active_db              which database is open
  lite.json               session key and PIN hash
```

To bring in existing databases, drop the `.db` files into `data/databases/`
before starting, or use Databases → Import in the app.

### Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `STC_DATA_DIR` | `/data` in the image, `./data` otherwise | Where databases, backups and the PIN live |
| `SESSION_COOKIE_SECURE` | `0` | Set to `1` when served over HTTPS |
| `PIN_RESET_KEY` | unset | Lets the lock screen clear a forgotten PIN |

There is no multi-user support or login beyond the optional PIN, so run it
on a private network or behind something that restricts access.

## Development

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
python -m backend.app        # http://localhost:5000
pytest
```

## Licence

AGPL-3.0, the same as [Sole-Trader Companion](https://github.com/JakeFlanagan/Sole-Trader-Companion), which it is based on.
