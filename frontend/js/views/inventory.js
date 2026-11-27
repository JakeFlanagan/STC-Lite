import { api } from "../api.js";
import { render as rerender } from "../app.js";
import { openEditor, advance, relist, openPriceCheck } from "../editor.js";
import {
  esc, money, profit, badge, pipelineBar, canAdvance, nextStatus, pipelineCompleteness, toast, openModal,
  PRIMARY_STATUSES, SECTION_LABELS, download,
} from "../util.js";

const prefs = loadPrefs();

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem("stc-inventory") || "{}");
  } catch (e) {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem("stc-inventory", JSON.stringify(prefs));
  } catch (e) {
    /* storage unavailable: preferences just don't persist */
  }
}

const SORTS = {
  pipeline: (a, b) => pipelineCompleteness(a) - pipelineCompleteness(b),
  name: (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  price: (a, b) => (a.sale_price || 0) - (b.sale_price || 0),
  profit: (a, b) => profit(a) - profit(b),
  newest: (a, b) => b.id - a.id,
};
const SORT_LABELS = { pipeline: "Progress", name: "Name", price: "Price", profit: "Profit", newest: "Newest" };

let selected = new Set();
let query = "";

export async function render(container) {
  const items = await api.items();
  selected = new Set([...selected].filter((id) => items.some((i) => i.id === id)));

  container.innerHTML = `
    <div class="toolbar">
      <input type="search" id="inv-search" placeholder="Search items, buyers, tracking…" value="${esc(query)}">
      <button class="primary-button" id="inv-add">+ Add item</button>
      <details class="menu">
        <summary class="secondary-button">More</summary>
        <div class="menu-body">
          <button id="inv-import">Import CSV</button>
          <button id="inv-export">Export CSV</button>
        </div>
      </details>
    </div>
    <div class="batch-bar" id="inv-batch" hidden>
      <span id="inv-batch-count"></span>
      <button class="secondary-button" data-batch="packed">Mark packed</button>
      <button class="secondary-button" data-batch="photos">Mark has photos</button>
      <button class="secondary-button" data-batch="archive">Archive</button>
      <button class="link-button" data-batch="clear">Clear</button>
    </div>
    <div id="inv-sections"></div>`;

  const sections = container.querySelector("#inv-sections");

  const draw = () => {
    const q = query.trim().toLowerCase();
    const match = (i) =>
      !q ||
      [i.name, i.buyer_name, i.tracking_ref, i.return_tracking_ref, i.listing_title, i.source, i.notes, i.sold_on]
        .some((v) => String(v || "").toLowerCase().includes(q));

    sections.innerHTML = PRIMARY_STATUSES.map((ps) => {
      const all = items.filter((i) => i.primary_status === ps && match(i));
      const showArchived = q || prefs[`archived-${ps}`];
      const archivedCount = all.filter((i) => i.archived).length;
      const visible = all.filter((i) => showArchived || !i.archived);
      if (!all.length && q) return "";
      const sortKey = prefs[`sort-${ps}`] || "pipeline";
      const asc = prefs[`asc-${ps}`] !== false;
      visible.sort((a, b) => (asc ? 1 : -1) * (SORTS[sortKey](a, b) || a.id - b.id));
      const collapsed = !q && prefs[`collapsed-${ps}`];
      return `
        <section class="card inv-section ${collapsed ? "collapsed" : ""}" data-ps="${ps}">
          <header class="section-head">
            <button class="section-toggle" data-toggle="${ps}">${collapsed ? "▸" : "▾"} ${SECTION_LABELS[ps]} <span class="count">${visible.length}</span></button>
            <div class="section-tools">
              <select data-sort="${ps}" aria-label="Sort ${SECTION_LABELS[ps]}">${Object.entries(SORT_LABELS)
                .map(([k, l]) => `<option value="${k}" ${k === sortKey ? "selected" : ""}>${l}</option>`)
                .join("")}</select>
              <button class="icon-button" data-dir="${ps}" title="Reverse order">${asc ? "↑" : "↓"}</button>
              ${archivedCount && !q ? `<button class="link-button" data-archived="${ps}">${prefs[`archived-${ps}`] ? "Hide" : "Show"} archived (${archivedCount})</button>` : ""}
            </div>
          </header>
          ${collapsed ? "" : visible.length ? `<div class="rows">${visible.map(row).join("")}</div>` : `<p class="muted empty">Nothing here.</p>`}
        </section>`;
    }).join("") || `<p class="muted empty">No items match "${esc(query)}".</p>`;
    updateBatch();
  };

  const row = (i) => {
    const listedOn = (i.listed_on || []).map((p) => (p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.platform)}</a>` : esc(p.platform))).join(", ");
    const next = canAdvance(i.primary_status, i.sub_status) ? nextStatus(i.primary_status, i.sub_status) : null;
    const flags = [
      i.primary_status === "List" && !i.has_photos ? "no photos" : "",
      i.primary_status === "List" && ["Active", "Reduced", "Relisted"].includes(i.sub_status) && !i.packed ? "not packed" : "",
      i.archived ? "archived" : "",
    ].filter(Boolean);
    return `
      <div class="item-row ${i.archived ? "archived" : ""}" data-id="${i.id}">
        <input type="checkbox" class="row-select" data-select="${i.id}" ${selected.has(i.id) ? "checked" : ""} aria-label="Select ${esc(i.name)}">
        <div class="row-main" data-open="${i.id}" role="button" tabindex="0">
          <span class="row-title">${esc(i.name)}</span>
          <span class="row-meta">${badge(i)} ${listedOn ? `<span class="muted small">${listedOn}</span>` : ""} ${i.buyer_name ? `<span class="muted small">· ${esc(i.buyer_name)}</span>` : ""} ${flags.map((f) => `<span class="flag">${f}</span>`).join("")}</span>
          ${pipelineBar(i.primary_status, i.sub_status)}
        </div>
        <div class="row-money">
          <span>${money(i.sale_price)}</span>
          <span class="small ${profit(i) < 0 ? "neg" : "muted"}">${money(profit(i))}</span>
        </div>
        <div class="row-actions">
          ${next ? `<button class="secondary-button small" data-advance="${i.id}" title="Move to ${esc(next)}">→ ${esc(next)}</button>` : ""}
          ${i.primary_status === "List" && (i.listed_on || []).length ? `<button class="icon-button" data-relist="${i.id}" title="Refresh listed dates">⟳</button>` : ""}
          <button class="icon-button" data-price="${i.id}" title="Check prices">£</button>
        </div>
      </div>`;
  };

  const updateBatch = () => {
    const bar = container.querySelector("#inv-batch");
    bar.hidden = selected.size === 0;
    container.querySelector("#inv-batch-count").textContent = `${selected.size} selected`;
  };

  const byId = (id) => items.find((i) => i.id === Number(id));

  sections.addEventListener("keydown", (e) => {
    const t = e.target.closest("[data-open]");
    if (t && (e.key === "Enter" || e.key === " ") && e.target === t) {
      e.preventDefault();
      openEditor(byId(t.dataset.open), () => rerender());
    }
  });
  sections.addEventListener("click", async (e) => {
    if (e.target.closest("a")) return;
    const t = e.target.closest("button, input, [data-open]");
    if (!t) return;
    const d = t.dataset;
    if (d.open) openEditor(byId(d.open), () => rerender());
    else if (d.advance) advance(byId(d.advance), () => rerender());
    else if (d.relist) relist(byId(d.relist), () => rerender());
    else if (d.price) openPriceCheck(byId(d.price).name);
    else if (d.toggle) {
      prefs[`collapsed-${d.toggle}`] = !prefs[`collapsed-${d.toggle}`];
      savePrefs();
      draw();
    } else if (d.dir) {
      prefs[`asc-${d.dir}`] = prefs[`asc-${d.dir}`] === false;
      savePrefs();
      draw();
    } else if (d.archived) {
      prefs[`archived-${d.archived}`] = !prefs[`archived-${d.archived}`];
      savePrefs();
      draw();
    } else if (d.select) {
      const id = Number(d.select);
      if (t.checked) selected.add(id);
      else selected.delete(id);
      updateBatch();
    }
  });
  sections.addEventListener("change", (e) => {
    const ps = e.target.dataset.sort;
    if (!ps) return;
    prefs[`sort-${ps}`] = e.target.value;
    savePrefs();
    draw();
  });

  container.querySelector("#inv-batch").addEventListener("click", async (e) => {
    const kind = e.target.dataset.batch;
    if (!kind) return;
    if (kind === "clear") {
      selected.clear();
      draw();
      return;
    }
    const updates = { packed: { packed: true }, photos: { has_photos: true }, archive: { archived: true } }[kind];
    await api.batchUpdate([...selected], updates);
    toast(`Updated ${selected.size} item${selected.size === 1 ? "" : "s"}`);
    selected.clear();
    rerender();
  });

  const search = container.querySelector("#inv-search");
  search.addEventListener("input", () => {
    query = search.value;
    draw();
  });
  container.querySelector("#inv-add").addEventListener("click", () => openEditor(null, () => rerender()));
  container.querySelector("#inv-export").addEventListener("click", async () => {
    const resp = await fetch("/api/items/csv", { credentials: "same-origin" });
    download("items.csv", await resp.text());
  });
  container.querySelector("#inv-import").addEventListener("click", () => importDialog());

  draw();
}

function importDialog() {
  openModal(
    `<h3>Import items from CSV</h3>
     <p class="muted small">One item per row with a header row. Only <code>name</code> is required. Recognised columns:
     name, primary_status, sub_status, sold_on, buyer_name, cost_price, sale_price, fees, shipping_cost,
     shipping_method, tracking_ref, source, status_date, paid_date, listing_title, listing_description, notes.</p>
     <input type="file" id="imp-file" accept=".csv,text/csv">
     <textarea id="imp-text" rows="8" placeholder="…or paste CSV here"></textarea>
     <div class="feedback" id="imp-feedback"></div>
     <div class="modal-actions">
       <button class="secondary-button" data-close>Cancel</button>
       <button class="primary-button" id="imp-go">Import</button>
     </div>`,
    (body, close) => {
      body.querySelector("[data-close]").addEventListener("click", close);
      body.querySelector("#imp-file").addEventListener("change", async (e) => {
        const f = e.target.files[0];
        if (f) body.querySelector("#imp-text").value = await f.text();
      });
      body.querySelector("#imp-go").addEventListener("click", async () => {
        try {
          const res = await api.importItems(body.querySelector("#imp-text").value);
          const skipped = res.skipped.map((s) => `<li>Row ${s.row}: ${esc(s.reason)}</li>`).join("");
          body.querySelector("#imp-feedback").innerHTML = `<div class="banner green">${res.created} item(s) created.</div>${skipped ? `<p>Skipped:</p><ul>${skipped}</ul>` : ""}`;
          rerender();
        } catch (err) {
          body.querySelector("#imp-feedback").innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
        }
      });
    }
  );
}
