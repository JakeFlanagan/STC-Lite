import { state, esc, money, num } from "../util.js";

// Buyer protection is charged to the buyer on top of the listing price and
// never touches the seller's payout, so it only changes what the buyer sees.
function ebayProtection(price) {
  const p = Math.min(price, 4000);
  return Math.min(p, 20) * 0.07 + Math.max(Math.min(p, 300) - 20, 0) * 0.04 + Math.max(p - 300, 0) * 0.02 + 0.1;
}

export function buyerProtection(platform, price) {
  if (price <= 0) return 0;
  if (platform === "Vinted") return price * 0.05 + 0.7;
  if (platform === "eBay") return ebayProtection(price);
  return 0;
}

// Inverse of price + buyerProtection(price). Both curves are piecewise
// linear and increasing, so each segment inverts directly.
export function priceFromItemTotal(platform, total) {
  if (platform === "Vinted") return Math.max((total - 0.7) / 1.05, 0);
  if (platform === "eBay") {
    if (total <= 20 + ebayProtection(20)) return Math.max((total - 0.1) / 1.07, 0);
    if (total <= 300 + ebayProtection(300)) return Math.max((total - 0.7) / 1.04, 0);
    if (total <= 4000 + ebayProtection(4000)) return Math.max((total - 6.7) / 1.02, 0);
    return total - ebayProtection(4000);
  }
  return Math.max(total, 0);
}

const calc = { price: 0, mode: "net", postageKey: "", sellerPaysPostage: false, overrides: {} };

function postageOptions() {
  const rates = (state.settings && state.settings.shipping_rates) || {};
  const out = [];
  for (const [carrier, tiers] of Object.entries(rates)) {
    for (const [tier, price] of Object.entries(tiers)) out.push({ key: `${carrier}|${tier}`, carrier, tier, price: Number(price) || 0 });
  }
  return out;
}

function rowsFor(postage) {
  const fees = (state.settings && state.settings.platform_fees) || {};
  return Object.entries(fees).map(([platform, pf]) => {
    const pct = (Number(pf.percent) || 0) / 100;
    const fixed = Number(pf.fixed) || 0;
    const override = calc.overrides[platform];
    let itemPrice;
    if (override !== undefined) itemPrice = override;
    else if (calc.mode === "buyer") itemPrice = calc.price;
    else itemPrice = (calc.price + (calc.sellerPaysPostage ? postage : 0) + fixed) / Math.max(1 - pct, 0.01);
    itemPrice = Math.max(itemPrice, 0);
    const payout = itemPrice * (1 - pct) - (itemPrice > 0 ? fixed : 0);
    const protection = buyerProtection(platform, itemPrice);
    const itemTotal = itemPrice + protection;
    return {
      platform, note: pf.note, pct, fixed, itemPrice, protection, itemTotal,
      buyerTotal: calc.sellerPaysPostage ? itemTotal : itemTotal + postage,
      net: calc.sellerPaysPostage ? payout - postage : payout,
    };
  });
}

export async function render(container) {
  const options = postageOptions();
  const carriers = [...new Set(options.map((o) => o.carrier))];

  container.innerHTML = `
    <section class="card">
      <h2>Fee calculator</h2>
      <div class="form-grid calc-inputs">
        <label>Price<input type="number" step="0.01" inputmode="decimal" id="c-price" value="${calc.price || ""}" placeholder="0.00"></label>
        <div class="segmented" id="c-mode" role="group" aria-label="What the price means">
          <button data-mode="net" class="${calc.mode === "net" ? "active" : ""}">I net this</button>
          <button data-mode="buyer" class="${calc.mode === "buyer" ? "active" : ""}">List at this</button>
        </div>
        <label>Postage<select id="c-postage"><option value="">None</option>${carriers
          .map((c) => `<optgroup label="${esc(c)}">${options.filter((o) => o.carrier === c).map((o) => `<option value="${esc(o.key)}" ${o.key === calc.postageKey ? "selected" : ""}>${esc(o.carrier)} ${esc(o.tier)} · ${money(o.price)}</option>`).join("")}</optgroup>`)
          .join("")}</select></label>
        <label class="check-row"><input type="checkbox" id="c-seller-pays" ${calc.sellerPaysPostage ? "checked" : ""}> I pay the postage</label>
      </div>
      <div class="table-scroll"><table class="data calc-table">
        <thead><tr><th>Platform</th><th class="num">List at</th><th class="num">Buyer protection</th><th class="num">Item total</th><th class="num">Buyer pays</th><th class="num">You net</th></tr></thead>
        <tbody id="c-rows"></tbody>
      </table></div>
      <p class="muted small">Type into "Item total" or "You net" to work backwards for one platform. <button class="link-button" id="c-clear">Clear overrides</button></p>
      <div id="c-notes" class="muted small"></div>
    </section>
    <section class="card">
      <details>
        <summary><h2 class="inline">What the buyer pays with each postage option</h2></summary>
        <div id="c-examples"></div>
      </details>
    </section>
    <section class="card">
      <details>
        <summary><h2 class="inline">Delivery rates</h2></summary>
        ${carriers.map((c) => `<h3>${esc(c)}</h3><table class="data compact"><tbody>${options.filter((o) => o.carrier === c).map((o) => `<tr><td>${esc(o.tier)}</td><td class="num">${money(o.price)}</td></tr>`).join("")}</tbody></table>`).join("") || '<p class="muted">No delivery rates set. Add them in Settings.</p>'}
      </details>
    </section>`;

  const postagePrice = () => (options.find((o) => o.key === calc.postageKey) || { price: 0 }).price;

  const draw = (skipCell) => {
    const rows = rowsFor(postagePrice());
    const tbody = container.querySelector("#c-rows");
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">Add platforms in Settings.</td></tr>';
      return;
    }
    if (tbody.children.length !== rows.length || !tbody.querySelector("input")) {
      tbody.innerHTML = rows
        .map(
          (r) => `<tr data-platform="${esc(r.platform)}">
            <th>${esc(r.platform)}${calc.overrides[r.platform] !== undefined ? ' <span class="flag">set</span>' : ""}</th>
            <td class="num" data-cell="itemPrice"></td>
            <td class="num" data-cell="protection"></td>
            <td class="num"><input class="cell-input" data-edit="itemTotal" inputmode="decimal"></td>
            <td class="num" data-cell="buyerTotal"></td>
            <td class="num"><input class="cell-input strong" data-edit="net" inputmode="decimal"></td>
          </tr>`
        )
        .join("");
    }
    for (const r of rows) {
      const tr = [...tbody.children].find((t) => t.dataset.platform === r.platform);
      tr.querySelector('[data-cell="itemPrice"]').textContent = money(r.itemPrice);
      tr.querySelector('[data-cell="protection"]').textContent = r.protection ? money(r.protection) : "-";
      tr.querySelector('[data-cell="buyerTotal"]').textContent = money(r.buyerTotal);
      for (const key of ["itemTotal", "net"]) {
        const input = tr.querySelector(`[data-edit="${key}"]`);
        if (input !== skipCell) input.value = r[key].toFixed(2);
        input.classList.toggle("neg", key === "net" && r.net < 0);
      }
      tr.querySelector("th").innerHTML = `${esc(r.platform)}${calc.overrides[r.platform] !== undefined ? ' <span class="flag">set</span>' : ""}`;
    }
    container.querySelector("#c-notes").innerHTML = rows
      .filter((r) => r.note)
      .map((r) => `<p><strong>${esc(r.platform)}:</strong> ${esc(r.note)}</p>`)
      .join("");

    const ex = container.querySelector("#c-examples");
    ex.innerHTML = options.length
      ? `<div class="table-scroll"><table class="data compact"><thead><tr><th>Postage</th>${rows.map((r) => `<th class="num">${esc(r.platform)}</th>`).join("")}</tr></thead><tbody>${options
          .map((o) => {
            const at = rowsFor(o.price);
            return `<tr><td>${esc(o.carrier)} ${esc(o.tier)}</td>${at.map((r) => `<td class="num">${money(r.buyerTotal)}</td>`).join("")}</tr>`;
          })
          .join("")}</tbody></table></div>`
      : '<p class="muted">No delivery rates set.</p>';
  };

  container.querySelector("#c-price").addEventListener("input", (e) => {
    calc.price = num(e.target.value);
    calc.overrides = {};
    draw();
  });
  container.querySelector("#c-mode").addEventListener("click", (e) => {
    if (!e.target.dataset.mode) return;
    calc.mode = e.target.dataset.mode;
    calc.overrides = {};
    container.querySelectorAll("#c-mode button").forEach((b) => b.classList.toggle("active", b.dataset.mode === calc.mode));
    draw();
  });
  container.querySelector("#c-postage").addEventListener("change", (e) => {
    calc.postageKey = e.target.value;
    draw();
  });
  container.querySelector("#c-seller-pays").addEventListener("change", (e) => {
    calc.sellerPaysPostage = e.target.checked;
    draw();
  });
  container.querySelector("#c-clear").addEventListener("click", () => {
    calc.overrides = {};
    draw();
  });
  container.querySelector("#c-rows").addEventListener("input", (e) => {
    const input = e.target.closest("[data-edit]");
    if (!input) return;
    const platform = input.closest("tr").dataset.platform;
    const typed = num(input.value);
    const r = rowsFor(postagePrice()).find((x) => x.platform === platform);
    if (input.dataset.edit === "itemTotal") {
      calc.overrides[platform] = priceFromItemTotal(platform, typed);
    } else {
      const payout = calc.sellerPaysPostage ? typed + postagePrice() : typed;
      calc.overrides[platform] = (payout + r.fixed) / Math.max(1 - r.pct, 0.01);
    }
    draw(input);
  });
  container.querySelector("#c-rows").addEventListener("focusout", () => draw());

  draw();
}
