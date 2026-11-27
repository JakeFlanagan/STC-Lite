import { api } from "../api.js";
import { render as rerender } from "../app.js";
import { openEditor, advance, relist } from "../editor.js";
import { esc, money, badge, countdown, fmtDate, canAdvance, nextStatus } from "../util.js";
import { barChart } from "../chart.js";

let chartMetric = "revenue";

export async function render(container) {
  const s = await api.stats();
  const byId = new Map();
  const remember = (list) => list.forEach((i) => byId.set(String(i.id), i));
  [s.listed_items, s.upcoming_deadlines, s.needs_description, s.needs_photos, s.needs_packing, s.unreimbursed_losses, s.stale_items].forEach(remember);

  const tile = (label, value, sub, tone = "") => `
    <div class="tile ${tone}"><div class="tile-label">${label}</div><div class="tile-value">${value}</div><div class="tile-sub muted">${sub}</div></div>`;

  const todoMap = new Map();
  const addTodo = (list, what) =>
    list.forEach((i) => {
      if (!todoMap.has(i.id)) todoMap.set(i.id, { i, what: [] });
      todoMap.get(i.id).what.push(what);
    });
  addTodo(s.needs_description, "write a description");
  addTodo(s.needs_photos, "take photos");
  addTodo(s.needs_packing, "pack it");
  const todo = [...todoMap.values()].map(({ i, what }) => ({ i, what: what.join(", ").replace(/^./, (c) => c.toUpperCase()) }));

  const upcoming = s.upcoming_deadlines.map((d) => {
    const left = countdown(d.due_at);
    const label = d.kind === "payment" ? "Payment releases" : "Return due back";
    return `
      <li class="${d.overdue ? "overdue" : ""}">
        <button class="link-row" data-open="${d.id}">
          <span>${esc(d.name)} ${badge(d)}</span>
          <span class="small ${d.overdue ? "neg" : "muted"}">${label} ${d.overdue ? "· overdue" : left ? `in ${left}` : ""} · ${fmtDate(d.due_at)}</span>
        </button>
        ${d.overdue && d.kind === "payment" ? `<button class="secondary-button small" data-advance="${d.id}">Mark paid</button>` : ""}
      </li>`;
  });

  container.innerHTML = `
    <div class="tiles">
      ${tile("Paid", money(s.paid_total), `${s.paid_count} sales · ${money(s.paid_profit)} profit`, "green")}
      ${tile("Pending", money(s.pending_total), `${s.pending_count} awaiting funds`, "amber")}
      ${tile("Listed", money(s.listed_total), `${s.listed_count} live · ${s.not_listed_count} not yet listed`)}
      ${tile("In progress", s.sold_active_count, "sold, not yet paid")}
      ${tile("Returns / refunds", `${s.return_count} / ${s.refunded_count}`, s.unreimbursed_total ? `${money(s.unreimbursed_total)} unrecovered` : "nothing lost", s.unreimbursed_total ? "red" : "")}
    </div>

    <div class="grid-2">
      <section class="card">
        <h2>Up and coming</h2>
        ${upcoming.length ? `<ul class="plain list">${upcoming.join("")}</ul>` : '<p class="muted">Nothing due soon.</p>'}
      </section>
      <section class="card">
        <h2>To-do</h2>
        ${todo.length ? `<ul class="plain list">${todo.map(({ i, what }) => `<li><button class="link-row" data-open="${i.id}"><span>${esc(i.name)}</span><span class="small muted">${what}</span></button></li>`).join("")}</ul>` : '<p class="muted">Nothing outstanding.</p>'}
      </section>
    </div>

    <section class="card">
      <h2>Active listings</h2>
      ${s.listed_items.length
        ? `<ul class="plain list">${s.listed_items
            .map(
              (i) => `<li class="${i.is_stale ? "stale" : ""}">
                <button class="link-row" data-open="${i.id}">
                  <span>${esc(i.name)} ${badge(i)}</span>
                  <span class="small ${i.is_stale ? "warn" : "muted"}">${money(i.sale_price)} · ${i.days_listed}d listed${i.is_stale ? " · stale" : ""}</span>
                </button>
                ${i.is_stale ? `<span class="row-actions">${canAdvance(i.primary_status, i.sub_status) ? `<button class="secondary-button small" data-advance="${i.id}">→ ${esc(nextStatus(i.primary_status, i.sub_status))}</button>` : ""}${(i.listed_on || []).length ? `<button class="secondary-button small" data-relist="${i.id}">Relist</button>` : ""}</span>` : ""}
              </li>`
            )
            .join("")}</ul>`
        : '<p class="muted">Nothing listed.</p>'}
    </section>

    ${s.unreimbursed_losses.length ? `
    <section class="card">
      <h2>Unrecovered losses</h2>
      <ul class="plain list">${s.unreimbursed_losses.map((i) => `<li><button class="link-row" data-open="${i.id}"><span>${esc(i.name)} ${badge(i)}</span><span class="small neg">${money(i.net_loss)}</span></button></li>`).join("")}</ul>
    </section>` : ""}

    <section class="card">
      <div class="section-head">
        <h2>Earnings by month</h2>
        <div class="segmented" id="chart-metric">
          <button data-metric="revenue" class="${chartMetric === "revenue" ? "active" : ""}">Revenue</button>
          <button data-metric="profit" class="${chartMetric === "profit" ? "active" : ""}">Profit</button>
        </div>
      </div>
      <div id="chart"></div>
    </section>`;

  const drawChart = () => {
    container.querySelector("#chart").innerHTML = s.monthly_trend.length
      ? barChart(s.monthly_trend.map((m) => ({ label: m.month, value: m[chartMetric], note: `${m.count} sale${m.count === 1 ? "" : "s"}` })))
      : '<p class="muted">No paid sales yet.</p>';
  };
  drawChart();

  container.querySelector("#chart-metric").addEventListener("click", (e) => {
    const m = e.target.dataset.metric;
    if (!m) return;
    chartMetric = m;
    container.querySelectorAll("#chart-metric button").forEach((b) => b.classList.toggle("active", b.dataset.metric === m));
    drawChart();
  });

  container.addEventListener("click", async (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.open) {
      const item = await api.item(t.dataset.open);
      openEditor(item, () => rerender());
    } else if (t.dataset.advance) {
      advance(byId.get(t.dataset.advance), () => rerender());
    } else if (t.dataset.relist) {
      relist(byId.get(t.dataset.relist), () => rerender());
    }
  });
}

