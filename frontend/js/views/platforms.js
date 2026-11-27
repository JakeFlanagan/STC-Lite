import { api } from "../api.js";
import { esc, money } from "../util.js";

const pct = (v) => (v === null || v === undefined ? "-" : `${v}%`);
const days = (v) => (v === null || v === undefined ? "-" : `${v}d`);

export async function render(container) {
  const rows = await api.platforms();
  const active = rows.filter((r) => r.sold_count || r.listed_count);
  container.innerHTML = `
    <section class="card">
      <h2>Platform breakdown</h2>
      ${active.length ? "" : '<p class="muted">No platform activity yet.</p>'}
      <div class="platform-cards">
        ${rows
          .map(
            (r) => `
          <article class="platform-card ${r.sold_count || r.listed_count ? "" : "quiet"}">
            <h3>${esc(r.platform)}</h3>
            <dl>
              <dt>Revenue</dt><dd>${money(r.revenue)}</dd>
              <dt>Profit</dt><dd class="${r.profit < 0 ? "neg" : ""}">${money(r.profit)}</dd>
              <dt>Sold / paid</dt><dd>${r.sold_count} / ${r.paid_count}</dd>
              <dt>Still listed</dt><dd>${r.listed_count}</dd>
              <dt>Sell-through</dt><dd>${pct(r.sell_through_rate)}</dd>
              <dt>Avg. time to sell</dt><dd>${days(r.avg_days_to_sell)}</dd>
              <dt>Avg. discount</dt><dd>${pct(r.avg_discount_percent)}</dd>
              <dt>Seller fee</dt><dd>${pct(r.fee_percent)}</dd>
              <dt>Returns / refunds</dt><dd>${r.return_count} / ${r.refund_count}</dd>
              <dt>Value lost</dt><dd class="${r.value_lost ? "neg" : ""}">${money(r.value_lost)}</dd>
            </dl>
          </article>`
          )
          .join("")}
      </div>
      <p class="muted small">Sell-through is paid sales as a share of paid plus still-listed on that platform. Time to sell runs from when the item was added to when it first went to Sold. Discount compares the first recorded price with the final sale price.</p>
    </section>`;
}
