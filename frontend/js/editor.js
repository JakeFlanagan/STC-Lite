// The item editor modal and the quick actions shared by Inventory and the
// Dashboard (advance, delete with undo, relist, price check).

import { api } from "./api.js";
import {
  state, esc, money, num, today, fmtDate, profit, toast, openModal, confirmDialog, missingFieldsDialog,
  SUB_STATUSES, PRIMARY_STATUSES, platformChoices, isPreShip, priceCheckUrl, copyText, badge,
} from "./util.js";

const BLANK = {
  name: "", primary_status: "List", sub_status: "Draft", listed_on: [], sold_on: "", buyer_name: "",
  cost_price: 0, sale_price: 0, fees: 0, shipping_cost: 0, shipping_method: "", packed: 0, has_photos: 0,
  tracking_ref: "", return_tracking_ref: "", return_shipping_method: "", return_shipping_cost: 0, source: "",
  status_date: "", paid_date: "", reimbursed: 0, reimbursed_amount: 0, refund_amount: 0, listing_title: "",
  listing_description: "", archived: 0, notes: "", relisted_count: 0,
};

function splitDateTime(value) {
  if (!value) return ["", ""];
  const [d, t] = String(value).split(/[ T]/);
  return [d || "", t ? t.slice(0, 5) : ""];
}

function joinDateTime(d, t) {
  if (!d) return "";
  return t ? `${d} ${t}:00` : d;
}

function statusDateLabel(ps, ss) {
  if (ps === "Sold" && ss === "Pending payment") return "Payment due date";
  if (ps === "Return" && (ss === "Label sent" || ss === "In transit")) return "Return due date";
  return "";
}

export async function advance(item, onDone) {
  try {
    await api.advanceItem(item.id);
  } catch (err) {
    if (err.body && err.body.error === "missing_fields") {
      const fields = await missingFieldsDialog(err.body.missing_fields, `Before moving ${item.name} on`);
      if (!fields) return;
      try {
        await api.advanceItem(item.id, fields);
      } catch (err2) {
        toast(err2.message, "red");
        return;
      }
    } else {
      toast(err.message, "red");
      return;
    }
  }
  onDone && onDone();
}

export async function deleteWithUndo(item, onDone) {
  await api.deleteItem(item.id);
  onDone && onDone();
  toast(`Deleted ${item.name}`, "", {
    label: "Undo",
    onClick: async () => {
      await api.undeleteItem(item.id);
      onDone && onDone();
    },
  });
}

export async function relist(item, onDone) {
  try {
    await api.relistPlatforms(item.id);
    toast("Platform dates refreshed");
    onDone && onDone();
  } catch (err) {
    toast(err.message, "red");
  }
}

export function openPriceCheck(name) {
  const links = (state.settings && state.settings.price_check_links) || [];
  if (!links.length) {
    toast("Add price check links in Settings first");
    return;
  }
  openModal(
    `<h3>Check prices</h3><p class="muted">${esc(name)}</p>
     <div class="link-list">${links
       .map((l) => `<a class="secondary-button" target="_blank" rel="noopener noreferrer" href="${esc(priceCheckUrl(l, name))}">${esc(l.label)}</a>`)
       .join("")}</div>
     <div class="modal-actions"><button class="secondary-button" data-close>Close</button></div>`,
    (body, close) => body.querySelector("[data-close]").addEventListener("click", close)
  );
}

function platformRows(listedOn) {
  const byPlatform = Object.fromEntries((listedOn || []).map((p) => [p.platform, p]));
  const names = [...new Set([...platformChoices(), ...Object.keys(byPlatform)])];
  return names
    .map((name) => {
      const p = byPlatform[name];
      return `
      <div class="platform-row" data-platform="${esc(name)}">
        <label class="check-row"><input type="checkbox" class="pl-on" ${p ? "checked" : ""}> ${esc(name)}</label>
        <input class="pl-url" placeholder="Listing URL" value="${esc(p ? p.url : "")}" ${p ? "" : "disabled"}>
        <input class="pl-date" type="date" value="${esc(p ? p.date : "")}" ${p ? "" : "disabled"} aria-label="${esc(name)} listed date">
      </div>`;
    })
    .join("");
}

function readPlatforms(body) {
  return [...body.querySelectorAll(".platform-row")]
    .filter((row) => row.querySelector(".pl-on").checked)
    .map((row) => ({
      platform: row.dataset.platform,
      url: row.querySelector(".pl-url").value.trim(),
      date: row.querySelector(".pl-date").value,
    }));
}

export function openEditor(existing, onSaved) {
  const item = { ...BLANK, ...(existing || {}) };
  const [sdDate, sdTime] = splitDateTime(item.status_date);
  const sym = esc((state.settings && state.settings.currency_symbol) || "£");
  const platforms = platformChoices();

  const html = `
    <div class="editor-head">
      <h3>${existing ? "Edit item" : "New item"}</h3>
      ${existing ? `<span class="muted small">#${item.id} · added ${fmtDate(item.created_at)}</span>` : ""}
    </div>
    <div class="editor">
      <label class="span-2">Item name<input id="f-name" value="${esc(item.name)}" autofocus></label>
      <label>Status<select id="f-ps">${PRIMARY_STATUSES.map((s) => `<option ${s === item.primary_status ? "selected" : ""}>${s}</option>`).join("")}</select></label>
      <label>Stage<select id="f-ss"></select></label>

      <label class="when-date">${"<span id='sd-label'></span>"}<span class="inline-fields"><input type="date" id="f-sd" value="${esc(sdDate)}"><input type="time" id="f-sdt" value="${esc(sdTime)}" aria-label="Time (optional)"></span></label>
      <label class="when-paid">Payment date<input type="date" id="f-paid" value="${esc(item.paid_date)}"></label>

      <fieldset class="span-2">
        <legend>Prices</legend>
        <div class="form-grid four">
          <label>Cost (${sym})<input id="f-cost" type="number" step="0.01" inputmode="decimal" value="${item.cost_price || ""}"></label>
          <label>Sale price (${sym})<input id="f-sale" type="number" step="0.01" inputmode="decimal" value="${item.sale_price || ""}"></label>
          <label>Fees (${sym})<input id="f-fees" type="number" step="0.01" inputmode="decimal" value="${item.fees || ""}"></label>
          <label>Postage (${sym})<input id="f-ship" type="number" step="0.01" inputmode="decimal" value="${item.shipping_cost || ""}"></label>
        </div>
        <div class="profit-line">Profit <strong id="f-profit"></strong></div>
      </fieldset>

      <fieldset class="span-2">
        <legend>Listed on</legend>
        <div id="f-platforms">${platformRows(item.listed_on)}</div>
      </fieldset>

      <fieldset class="span-2 when-sale">
        <legend>Sale</legend>
        <div class="form-grid">
          <label>Sold on<select id="f-soldon"><option value=""></option>${[...new Set([...platforms, item.sold_on].filter(Boolean))].map((p) => `<option ${p === item.sold_on ? "selected" : ""}>${esc(p)}</option>`).join("")}</select></label>
          <label>Buyer username<input id="f-buyer" value="${esc(item.buyer_name)}"></label>
          <label>Tracking reference<input id="f-track" value="${esc(item.tracking_ref)}"></label>
          <label>Shipping method<input id="f-shipm" list="ship-methods" value="${esc(item.shipping_method)}"></label>
        </div>
      </fieldset>

      <fieldset class="span-2 when-return">
        <legend>Return</legend>
        <div class="form-grid">
          <label>Return tracking reference<input id="f-rtrack" value="${esc(item.return_tracking_ref)}"></label>
          <label>Return shipping method<input id="f-rshipm" list="ship-methods" value="${esc(item.return_shipping_method)}"></label>
          <label>Return label cost (${sym})<input id="f-rcost" type="number" step="0.01" inputmode="decimal" value="${item.return_shipping_cost || ""}"></label>
        </div>
      </fieldset>

      <fieldset class="span-2 when-refund">
        <legend>Refund</legend>
        <div class="form-grid">
          <label>Refunded to buyer (${sym})<input id="f-refund" type="number" step="0.01" inputmode="decimal" value="${item.refund_amount || ""}"></label>
          <label class="check-row"><input type="checkbox" id="f-reimb" ${item.reimbursed ? "checked" : ""}> Reimbursed by platform</label>
          <label>Reimbursed amount (${sym})<input id="f-reimbamt" type="number" step="0.01" inputmode="decimal" value="${item.reimbursed_amount || ""}"></label>
        </div>
      </fieldset>

      <label class="span-2">Source (where bought / from)<input id="f-source" value="${esc(item.source)}"></label>

      <fieldset class="span-2">
        <legend>Listing</legend>
        <label>Title<span class="inline-fields"><input id="f-title" value="${esc(item.listing_title)}"><button type="button" class="secondary-button" data-copy="f-title">Copy</button></span></label>
        <label>Description<textarea id="f-desc" rows="6">${esc(item.listing_description)}</textarea></label>
        <div class="button-row">
          <button type="button" class="secondary-button" data-copy="f-desc">Copy description</button>
          <button type="button" class="secondary-button" id="f-template">Insert template</button>
          <button type="button" class="secondary-button" id="f-pricecheck">Check prices</button>
        </div>
      </fieldset>

      <div class="span-2 check-group">
        <label class="check-row when-preship"><input type="checkbox" id="f-packed" ${item.packed ? "checked" : ""}> Packed</label>
        <label class="check-row when-preship"><input type="checkbox" id="f-photos" ${item.has_photos ? "checked" : ""}> Has photos</label>
        <label class="check-row"><input type="checkbox" id="f-archived" ${item.archived ? "checked" : ""}> Archived</label>
        ${existing ? `<span class="relisted">Relisted: <strong id="f-relisted">${item.relisted_count || 0}</strong> <button type="button" class="link-button" id="f-reset-relisted">reset</button></span>` : ""}
      </div>

      <label class="span-2">Notes<textarea id="f-notes" rows="3">${esc(item.notes)}</textarea></label>

      ${existing ? `
      <details class="span-2 history" data-kind="prices"><summary>Price history</summary><div class="history-body muted">Loading…</div></details>
      <details class="span-2 history" data-kind="sales"><summary>Past sales</summary><div class="history-body muted">Loading…</div></details>
      <details class="span-2 history" data-kind="log"><summary>Activity log</summary>
        <div class="inline-fields"><input id="f-note" placeholder="Add a note"><button type="button" class="secondary-button" id="f-addnote">Add</button></div>
        <div class="history-body muted">Loading…</div>
      </details>` : ""}
    </div>
    <datalist id="ship-methods">${Object.keys((state.settings && state.settings.shipping_rates) || {}).map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
    <div class="feedback" id="f-feedback"></div>
    <div class="modal-actions sticky">
      ${existing ? '<button class="danger-button" id="f-delete">Delete</button>' : ""}
      <span class="spacer"></span>
      <button class="secondary-button" id="f-cancel">Cancel</button>
      <button class="primary-button" id="f-save">Save</button>
    </div>`;

  openModal(html, (body, close) => {
    const $ = (sel) => body.querySelector(sel);
    const ps = $("#f-ps");
    const ss = $("#f-ss");

    const fillStages = (keep) => {
      const opts = SUB_STATUSES[ps.value];
      ss.innerHTML = opts.map((s) => `<option ${s === keep ? "selected" : ""}>${s}</option>`).join("");
    };
    const sync = () => {
      const p = ps.value;
      const s = ss.value;
      const dateLabel = statusDateLabel(p, s);
      body.querySelector(".when-date").hidden = !dateLabel;
      $("#sd-label").textContent = dateLabel;
      body.querySelector(".when-paid").hidden = !(p === "Sold" && s === "Paid") && !item.paid_date;
      body.querySelector(".when-sale").hidden = p === "List";
      body.querySelector(".when-return").hidden = p !== "Return";
      body.querySelector(".when-refund").hidden = !(p === "Refund" || (p === "Return" && s === "Lost in transit"));
      body.querySelectorAll(".when-preship").forEach((el) => (el.hidden = !isPreShip(p, s)));
    };
    const updateProfit = () => {
      const p = profit({
        sale_price: num($("#f-sale").value), cost_price: num($("#f-cost").value), fees: num($("#f-fees").value),
        shipping_cost: num($("#f-ship").value), return_shipping_cost: num($("#f-rcost").value),
      });
      $("#f-profit").textContent = money(p);
      $("#f-profit").className = p < 0 ? "neg" : "pos";
    };

    fillStages(item.sub_status);
    sync();
    updateProfit();
    ps.addEventListener("change", () => {
      fillStages(SUB_STATUSES[ps.value][0]);
      sync();
    });
    ss.addEventListener("change", sync);
    ["#f-sale", "#f-cost", "#f-fees", "#f-ship", "#f-rcost"].forEach((s) => $(s).addEventListener("input", updateProfit));

    body.querySelectorAll(".platform-row").forEach((row) => {
      row.querySelector(".pl-on").addEventListener("change", (e) => {
        const on = e.target.checked;
        row.querySelector(".pl-url").disabled = !on;
        row.querySelector(".pl-date").disabled = !on;
        if (on && !row.querySelector(".pl-date").value) row.querySelector(".pl-date").value = today();
      });
    });

    body.querySelectorAll("[data-copy]").forEach((btn) =>
      btn.addEventListener("click", () => copyText($(`#${btn.dataset.copy}`).value))
    );
    $("#f-pricecheck").addEventListener("click", () => openPriceCheck($("#f-name").value || item.name));
    $("#f-template").addEventListener("click", async () => {
      const list = await api.templates();
      if (!list.length) {
        toast("No templates yet. Add some on the Templates tab.");
        return;
      }
      openModal(
        `<h3>Insert template</h3><div class="template-pick">${list
          .map((t) => `<button class="template-option" data-id="${t.id}"><span class="muted small">${esc(t.category)}</span><span>${esc(t.text.slice(0, 160))}${t.text.length > 160 ? "…" : ""}</span></button>`)
          .join("")}</div><div class="modal-actions"><button class="secondary-button" data-close>Cancel</button></div>`,
        (pick, closePick) => {
          pick.querySelector("[data-close]").addEventListener("click", closePick);
          pick.querySelectorAll(".template-option").forEach((b) =>
            b.addEventListener("click", () => {
              const t = list.find((x) => String(x.id) === b.dataset.id);
              const desc = $("#f-desc");
              desc.value = desc.value ? `${desc.value.trimEnd()}\n\n${t.text}` : t.text;
              closePick();
            })
          );
        }
      );
    });

    const collect = () => ({
      ...item,
      name: $("#f-name").value.trim(),
      primary_status: ps.value,
      sub_status: ss.value,
      status_date: body.querySelector(".when-date").hidden ? item.status_date : joinDateTime($("#f-sd").value, $("#f-sdt").value),
      paid_date: $("#f-paid").value,
      cost_price: num($("#f-cost").value),
      sale_price: num($("#f-sale").value),
      fees: num($("#f-fees").value),
      shipping_cost: num($("#f-ship").value),
      listed_on: readPlatforms(body),
      sold_on: $("#f-soldon").value,
      buyer_name: $("#f-buyer").value.trim(),
      tracking_ref: $("#f-track").value.trim(),
      shipping_method: $("#f-shipm").value.trim(),
      return_tracking_ref: $("#f-rtrack").value.trim(),
      return_shipping_method: $("#f-rshipm").value.trim(),
      return_shipping_cost: num($("#f-rcost").value),
      refund_amount: num($("#f-refund").value),
      reimbursed: $("#f-reimb").checked,
      reimbursed_amount: num($("#f-reimbamt").value),
      source: $("#f-source").value.trim(),
      listing_title: $("#f-title").value.trim(),
      listing_description: $("#f-desc").value,
      packed: $("#f-packed").checked,
      has_photos: $("#f-photos").checked,
      archived: $("#f-archived").checked,
      notes: $("#f-notes").value,
    });

    const save = async (extra = {}) => {
      const data = { ...collect(), ...extra };
      if (!data.name) {
        $("#f-feedback").innerHTML = '<div class="banner red">Item name is required.</div>';
        return;
      }
      try {
        const result = existing ? await api.updateItem(item.id, data) : await api.createItem(data);
        close();
        if (result.warning) toast(result.warning, "amber");
        else toast(existing ? "Saved" : "Item added");
        onSaved && onSaved(result.item);
      } catch (err) {
        if (err.body && err.body.error === "missing_fields") {
          const fields = await missingFieldsDialog(err.body.missing_fields, `${data.sub_status} needs a few details`);
          if (fields) save({ ...extra, ...fields });
          return;
        }
        $("#f-feedback").innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
      }
    };

    $("#f-save").addEventListener("click", () => save());
    $("#f-cancel").addEventListener("click", close);
    body.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save();
    });

    if (!existing) return;

    $("#f-delete").addEventListener("click", async () => {
      close();
      await deleteWithUndo(item, () => onSaved && onSaved(null));
    });
    $("#f-reset-relisted").addEventListener("click", async () => {
      if (!(await confirmDialog("Reset the Relisted count?", "This sets it back to 0.", { confirmLabel: "Reset" }))) return;
      await api.resetRelisted(item.id);
      $("#f-relisted").textContent = "0";
      item.relisted_count = 0;
    });

    const loaders = {
      prices: async (el) => {
        const rows = await api.priceHistory(item.id);
        el.innerHTML = rows.length
          ? `<ul class="plain">${rows.map((r) => `<li><strong>${money(r.price)}</strong> <span class="muted">${fmtDate(r.recorded_at)}</span></li>`).join("")}</ul>`
          : "No price changes recorded.";
      },
      sales: async (el) => {
        const rows = await api.saleHistory(item.id);
        el.innerHTML = rows.length
          ? rows
              .map(
                (s) => `<div class="past-sale">
                  <div><strong>${esc(s.sold_on || "Unknown platform")}</strong> · ${esc(s.buyer_name || "unknown buyer")} · ${money(s.sale_price)}</div>
                  <div class="muted small">${esc(s.ended_status)} · ended ${fmtDate(s.ended_at)}${s.paid_date ? ` · paid ${fmtDate(s.paid_date)}` : ""}${s.tracking_ref ? ` · ${esc(s.tracking_ref)}` : ""}</div>
                  <div class="small">Return postage ${money(s.return_shipping_cost)} <button class="link-button" data-sale="${s.id}" data-cost="${s.return_shipping_cost}">edit</button></div>
                </div>`
              )
              .join("")
          : "No past sales recorded yet.";
        el.querySelectorAll("[data-sale]").forEach((b) =>
          b.addEventListener("click", async () => {
            const value = prompt("Return shipping cost", b.dataset.cost);
            if (value === null) return;
            try {
              await api.updateSale(item.id, Number(b.dataset.sale), num(value));
              loaders.sales(el);
            } catch (err) {
              toast(err.message, "red");
            }
          })
        );
      },
      log: async (el) => {
        const rows = await api.itemLog(item.id);
        el.innerHTML = rows.length
          ? `<ul class="plain log">${rows.map((r) => `<li><span class="muted small">${fmtDate(r.created_at)}</span> ${esc(r.note)}</li>`).join("")}</ul>`
          : "No activity yet.";
      },
    };
    body.querySelectorAll("details.history").forEach((d) => {
      d.addEventListener("toggle", () => {
        if (d.open && !d.dataset.loaded) {
          d.dataset.loaded = "1";
          loaders[d.dataset.kind](d.querySelector(".history-body"));
        }
      });
    });
    $("#f-addnote").addEventListener("click", async () => {
      const note = $("#f-note").value.trim();
      if (!note) return;
      await api.addLog(item.id, note);
      $("#f-note").value = "";
      loaders.log(body.querySelector('details[data-kind="log"] .history-body'));
    });
  }, { wide: true });
}

export function itemSummary(item) {
  return `<span class="item-name">${esc(item.name)}</span> ${badge(item)}`;
}
