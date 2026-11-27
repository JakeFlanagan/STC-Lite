import { api } from "../api.js";
import { render as rerender } from "../app.js";
import { openEditor } from "../editor.js";
import { esc, money, num, today, fmtDate, toast, openModal, confirmDialog, download } from "../util.js";
import { barChart } from "../chart.js";

function currentTaxYear() {
  const d = new Date();
  const start = d.getMonth() > 3 || (d.getMonth() === 3 && d.getDate() >= 6) ? d.getFullYear() : d.getFullYear() - 1;
  return { from: `${start}-04-06`, to: `${start + 1}-04-05`, label: `${start}/${String(start + 1).slice(2)}` };
}

const range = { from: "", to: "" };

export async function render(container) {
  const t = await api.tax(range.from, range.to);
  const ty = currentTaxYear();
  const tot = t.totals;

  const monthly = {};
  for (const i of t.items) {
    const m = i.paid_date.slice(0, 7);
    monthly[m] = (monthly[m] || 0) + (i.sale_price || 0) - (i.cost_price || 0) - (i.fees || 0) - (i.shipping_cost || 0) - (i.return_shipping_cost || 0);
  }

  container.innerHTML = `
    <section class="card">
      <div class="section-head">
        <h2>Tax summary</h2>
        <div class="range">
          <label>From<input type="date" id="t-from" value="${esc(range.from)}"></label>
          <label>To<input type="date" id="t-to" value="${esc(range.to)}"></label>
          <button class="secondary-button" id="t-ty">Tax year ${ty.label}</button>
          <button class="link-button" id="t-all">All time</button>
        </div>
      </div>
      ${t.unaccounted.length ? `
        <div class="banner amber">
          ${t.unaccounted.length} paid item${t.unaccounted.length === 1 ? " has" : "s have"} no payment date, so ${t.unaccounted.length === 1 ? "it isn't" : "they aren't"} counted below.
          <ul class="plain">${t.unaccounted.map((i) => `<li>${esc(i.name)} · ${money(i.sale_price)} <input type="date" data-paid-for="${i.id}" value="${today()}"> <button class="secondary-button small" data-set-paid="${i.id}">Set date</button></li>`).join("")}</ul>
        </div>` : ""}
      <div class="tiles">
        <div class="tile green"><div class="tile-label">Revenue</div><div class="tile-value">${money(tot.revenue)}</div><div class="tile-sub muted">${tot.count} sales</div></div>
        <div class="tile"><div class="tile-label">Item costs</div><div class="tile-value">${money(tot.costs)}</div></div>
        <div class="tile"><div class="tile-label">Fees</div><div class="tile-value">${money(tot.fees)}</div></div>
        <div class="tile"><div class="tile-label">Postage</div><div class="tile-value">${money(tot.shipping)}</div><div class="tile-sub muted">+ ${money(tot.return_shipping_total)} returns</div></div>
        <div class="tile"><div class="tile-label">Expenses</div><div class="tile-value">${money(tot.expenses_total)}</div></div>
        <div class="tile ${tot.profit < 0 ? "red" : "green"}"><div class="tile-label">Profit</div><div class="tile-value">${money(tot.profit)}</div></div>
      </div>
      <p class="muted small">Sales count on the date the platform released the money, not the date you withdrew it. This is a running total to help with your return, not tax advice.</p>
    </section>

    <section class="card">
      <h2>Profit by month</h2>
      ${Object.keys(monthly).length ? barChart(Object.keys(monthly).sort().map((m) => ({ label: m, value: monthly[m] }))) : '<p class="muted">No paid sales in this range.</p>'}
    </section>

    <section class="card">
      <h2>Tax year breakdown</h2>
      ${t.quarterly_trend.length ? `<div class="table-scroll"><table class="data">
        <thead><tr><th>Tax year</th><th>Quarter</th><th class="num">Revenue</th><th class="num">Costs + fees + postage</th><th class="num">Expenses</th><th class="num">Return postage</th><th class="num">Profit</th><th class="num">Sales</th></tr></thead>
        <tbody>${t.quarterly_trend.map((q) => `<tr><td>${esc(q.tax_year)}</td><td>${q.quarter}</td><td class="num">${money(q.revenue)}</td><td class="num">${money(q.costs + q.fees + q.shipping)}</td><td class="num">${money(q.expenses_total)}</td><td class="num">${money(q.return_shipping_total)}</td><td class="num ${q.profit < 0 ? "neg" : ""}"><strong>${money(q.profit)}</strong></td><td class="num">${q.count}</td></tr>`).join("")}</tbody>
      </table></div>` : '<p class="muted">Nothing in this range.</p>'}
    </section>

    <section class="card">
      <div class="section-head"><h2>Paid items</h2><button class="secondary-button" id="t-csv">Export CSV</button></div>
      ${t.items.length ? `<div class="table-scroll"><table class="data">
        <thead><tr><th>Item</th><th>Platform</th><th class="num">Revenue</th><th class="num">Cost</th><th class="num">Fees</th><th class="num">Postage</th><th class="num">Profit</th><th>Paid</th></tr></thead>
        <tbody>${t.items.map((i) => {
          const p = (i.sale_price || 0) - (i.cost_price || 0) - (i.fees || 0) - (i.shipping_cost || 0) - (i.return_shipping_cost || 0);
          return `<tr class="clickable" data-open="${i.id}"><td>${esc(i.name)}</td><td>${esc(i.sold_on)}</td><td class="num">${money(i.sale_price)}</td><td class="num">${money(i.cost_price)}</td><td class="num">${money(i.fees)}</td><td class="num">${money(i.shipping_cost)}</td><td class="num ${p < 0 ? "neg" : ""}">${money(p)}</td><td>${fmtDate(i.paid_date)}</td></tr>`;
        }).join("")}</tbody>
      </table></div>` : '<p class="muted">No paid items in this date range.</p>'}
    </section>

    <section class="card">
      <div class="section-head"><h2>Expenses</h2><button class="primary-button" id="t-add-exp">+ Add expense</button></div>
      <p class="muted small">Business costs not tied to one item: packaging, mileage, subscriptions and so on. ${range.from || range.to ? "Showing this date range." : ""}</p>
      ${t.expenses.length ? `<div class="table-scroll"><table class="data">
        <thead><tr><th>Date</th><th>Description</th><th>Category</th><th class="num">Amount</th><th></th></tr></thead>
        <tbody>${t.expenses.map((e) => `<tr><td>${fmtDate(e.expense_date)}</td><td>${esc(e.description)}${e.notes ? `<div class="muted small">${esc(e.notes)}</div>` : ""}</td><td>${esc(e.category)}</td><td class="num">${money(e.amount)}</td><td class="num"><button class="link-button" data-edit-exp="${e.id}">Edit</button></td></tr>`).join("")}</tbody>
      </table></div>` : '<p class="muted">No expenses in this range.</p>'}
    </section>`;

  const setRange = (from, to) => {
    range.from = from;
    range.to = to;
    rerender();
  };
  container.querySelector("#t-from").addEventListener("change", (e) => setRange(e.target.value, range.to));
  container.querySelector("#t-to").addEventListener("change", (e) => setRange(range.from, e.target.value));
  container.querySelector("#t-ty").addEventListener("click", () => setRange(ty.from, ty.to));
  container.querySelector("#t-all").addEventListener("click", () => setRange("", ""));
  container.querySelector("#t-csv").addEventListener("click", async () => {
    const resp = await fetch(`/api/tax/csv?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`, { credentials: "same-origin" });
    download(`tax_export${range.from ? `_${range.from}` : ""}${range.to ? `_${range.to}` : ""}.csv`, await resp.text());
  });
  container.querySelector("#t-add-exp").addEventListener("click", () => expenseDialog(null));

  container.addEventListener("click", async (e) => {
    const t2 = e.target.closest("[data-open], [data-set-paid], [data-edit-exp]");
    if (!t2) return;
    if (t2.dataset.setPaid) {
      const value = container.querySelector(`[data-paid-for="${t2.dataset.setPaid}"]`).value;
      try {
        await api.setPaidDate(t2.dataset.setPaid, value);
        toast("Payment date set");
        rerender();
      } catch (err) {
        toast(err.message, "red");
      }
    } else if (t2.dataset.editExp) {
      expenseDialog(t.expenses.find((x) => String(x.id) === t2.dataset.editExp));
    } else if (t2.dataset.open) {
      openEditor(await api.item(t2.dataset.open), () => rerender());
    }
  });
}

function expenseDialog(existing) {
  const e = existing || { description: "", category: "", amount: "", expense_date: today(), notes: "" };
  openModal(
    `<h3>${existing ? "Edit expense" : "New expense"}</h3>
     <div class="form-grid">
       <label class="span-2">Description<input id="e-desc" value="${esc(e.description)}"></label>
       <label>Category<input id="e-cat" list="e-cats" value="${esc(e.category)}"></label>
       <label>Amount<input id="e-amt" type="number" step="0.01" inputmode="decimal" value="${esc(e.amount)}"></label>
       <label>Date<input id="e-date" type="date" value="${esc(e.expense_date)}"></label>
       <label class="span-2">Notes<textarea id="e-notes" rows="2">${esc(e.notes)}</textarea></label>
     </div>
     <datalist id="e-cats"><option value="Packaging"><option value="Postage supplies"><option value="Mileage"><option value="Storage"><option value="Subscriptions"><option value="Equipment"></datalist>
     <div class="feedback"></div>
     <div class="modal-actions">
       ${existing ? '<button class="danger-button" id="e-del">Delete</button>' : ""}
       <span class="spacer"></span>
       <button class="secondary-button" data-close>Cancel</button>
       <button class="primary-button" id="e-save">Save</button>
     </div>`,
    (body, close) => {
      body.querySelector("[data-close]").addEventListener("click", close);
      body.querySelector("#e-save").addEventListener("click", async () => {
        const data = {
          description: body.querySelector("#e-desc").value.trim(),
          category: body.querySelector("#e-cat").value.trim(),
          amount: num(body.querySelector("#e-amt").value),
          expense_date: body.querySelector("#e-date").value,
          notes: body.querySelector("#e-notes").value,
        };
        if (!data.description || !data.amount) {
          body.querySelector(".feedback").innerHTML = '<div class="banner red">Add a description and an amount.</div>';
          return;
        }
        try {
          if (existing) await api.updateExpense(existing.id, data);
          else await api.createExpense(data);
          close();
          rerender();
        } catch (err) {
          body.querySelector(".feedback").innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
        }
      });
      if (existing) {
        body.querySelector("#e-del").addEventListener("click", async () => {
          if (!(await confirmDialog("Delete expense?", e.description, { confirmLabel: "Delete", danger: true }))) return;
          await api.deleteExpense(existing.id);
          close();
          rerender();
        });
      }
    }
  );
}
