// Shared helpers: formatting, the status pipeline rules, modal and toast.

export const state = { settings: null };

export const SUB_STATUSES = {
  List: ["Draft", "Ready to list", "Active", "Reduced", "Relisted"],
  Sold: ["Needs Shipping", "Shipped", "At collection point", "Pending payment", "Paid"],
  Return: ["Label sent", "In transit", "Returned", "Lost in transit", "Defaulted"],
  Refund: ["Partial refund", "Item lost", "Item damaged", "Cancelled by seller", "Cancelled by buyer"],
};
export const PRIMARY_STATUSES = ["List", "Sold", "Return", "Refund"];
export const SECTION_LABELS = { List: "Listings", Sold: "Sold", Return: "Returns", Refund: "Refunds" };

const PIPELINES = {
  List: ["Draft", "Ready to list", "Active", "Reduced"],
  Sold: ["Needs Shipping", "Shipped", "At collection point", "Pending payment", "Paid"],
  Return: ["Label sent", "In transit", "Returned"],
};

export function pipelineFor(ps) {
  return PIPELINES[ps] || null;
}

export function canAdvance(ps, ss) {
  const chain = pipelineFor(ps);
  if (!chain) return false;
  const idx = chain.indexOf(ss);
  return idx !== -1 && idx < chain.length - 1;
}

export function nextStatus(ps, ss) {
  const chain = pipelineFor(ps);
  return chain ? chain[chain.indexOf(ss) + 1] : null;
}

export function pipelineCompleteness(item) {
  const chain = pipelineFor(item.primary_status);
  if (!chain) return 1;
  const idx = chain.indexOf(item.sub_status);
  if (idx === -1) return 1;
  return (idx + 0.5) / chain.length;
}

export function pipelineBar(ps, ss) {
  const chain = pipelineFor(ps);
  if (!chain) return "";
  const idx = chain.indexOf(ss);
  if (idx === -1) return "";
  return `<div class="pipeline" title="${esc(ss)}">${chain
    .map((s, i) => `<span class="${i < idx ? "done" : i === idx ? "current" : ""}" title="${esc(s)}"></span>`)
    .join("")}</div>`;
}

export function badgeClass(ps, ss) {
  if (ps === "Sold" && ss === "Paid") return "green";
  if (ps === "Sold" && ss === "Pending payment") return "amber";
  if (ps === "Sold") return "cyan";
  if (ps === "List") return ss === "Draft" || ss === "Ready to list" ? "gray" : "purple";
  if (ps === "Return") {
    if (ss === "Returned") return "cyan";
    if (ss === "Lost in transit" || ss === "Defaulted") return "red";
    return "amber";
  }
  if (ps === "Refund") return "red";
  return "gray";
}

export function badge(item) {
  return `<span class="badge ${badgeClass(item.primary_status, item.sub_status)}">${esc(item.sub_status)}</span>`;
}

export function isPreShip(ps, ss) {
  return ps === "List" || (ps === "Sold" && ss === "Needs Shipping");
}

export function profit(i) {
  return (i.sale_price || 0) - (i.cost_price || 0) - (i.fees || 0) - (i.shipping_cost || 0) - (i.return_shipping_cost || 0);
}

export function platformChoices() {
  const keys = Object.keys((state.settings && state.settings.platform_fees) || {});
  return [...(keys.length ? keys : ["Vinted", "eBay", "Facebook"]), "Other"];
}

export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function money(value) {
  const sym = (state.settings && state.settings.currency_symbol) || "£";
  const n = Number(value) || 0;
  const abs = Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${n < 0 ? "-" : ""}${sym}${abs}`;
}

export function num(value) {
  const n = parseFloat(String(value ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function fmtDate(value) {
  if (!value) return "";
  const d = new Date(String(value).replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return esc(value);
  const opts = { day: "numeric", month: "short", year: "numeric" };
  const hasTime = String(value).length > 10 && !/00:00(:00)?$/.test(value);
  return d.toLocaleDateString("en-GB", opts) + (hasTime ? ` ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : "");
}

export function dueDeadline(statusDate) {
  if (!statusDate) return null;
  if (statusDate.length <= 10) {
    const d = new Date(`${statusDate}T00:00:00`);
    d.setDate(d.getDate() + 1);
    return d;
  }
  const d = new Date(statusDate.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function countdown(target) {
  const ms = new Date(String(target).replace(" ", "T")) - new Date();
  if (ms <= 0) return null;
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return h >= 48 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${m}m`;
}

export function priceCheckUrl(link, name) {
  return String(link.url || "").replace("{query}", encodeURIComponent(name || ""));
}

export function download(filename, content, type = "text/csv") {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied to clipboard");
  } catch (e) {
    toast("Couldn't copy. Select the text and copy it by hand.", "red");
  }
}

// ---- toast ----

export function toast(message, tone = "", action = null) {
  const root = document.getElementById("toast-root");
  const el = document.createElement("div");
  el.className = `toast ${tone}`;
  el.innerHTML = `<span>${esc(message)}</span>`;
  if (action) {
    const btn = document.createElement("button");
    btn.textContent = action.label;
    btn.addEventListener("click", () => {
      action.onClick();
      el.remove();
    });
    el.appendChild(btn);
  }
  root.appendChild(el);
  setTimeout(() => el.remove(), action ? 7000 : 3500);
}

// ---- modal ----

let modalStack = [];

export function openModal(html, onMount, { wide = false } = {}) {
  const root = document.getElementById("modal-root");
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `<div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
  root.appendChild(overlay);
  const body = overlay.querySelector(".modal");
  const close = () => {
    overlay.remove();
    modalStack = modalStack.filter((m) => m !== close);
    document.body.classList.toggle("modal-open", modalStack.length > 0);
  };
  modalStack.push(close);
  document.body.classList.add("modal-open");
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  if (onMount) onMount(body, close);
  const first = body.querySelector("[autofocus], input, select, textarea");
  if (first) first.focus();
  return close;
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && modalStack.length) modalStack[modalStack.length - 1]();
});

export function confirmDialog(title, message, { confirmLabel = "Confirm", danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    openModal(
      `<h3>${esc(title)}</h3><p class="muted">${esc(message)}</p>
       <div class="modal-actions">
         <button class="secondary-button" data-act="cancel">Cancel</button>
         <button class="${danger ? "danger-button" : "primary-button"}" data-act="ok">${esc(confirmLabel)}</button>
       </div>`,
      (body, close) => {
        body.querySelector('[data-act="cancel"]').addEventListener("click", () => close());
        body.querySelector('[data-act="ok"]').addEventListener("click", () => {
          done = true;
          close();
          resolve(true);
        });
        const observer = new MutationObserver(() => {
          if (!body.isConnected) {
            observer.disconnect();
            if (!done) resolve(false);
          }
        });
        observer.observe(document.getElementById("modal-root"), { childList: true });
      }
    );
  });
}

// Asks for the fields a status change needs. Resolves with
// {field: value} or null if cancelled.
export function missingFieldsDialog(missing, title = "A few details first") {
  return new Promise((resolve) => {
    let done = false;
    const inputs = missing
      .map((f) => {
        const id = `mf-${f.field}`;
        if (f.type === "boolean") {
          return `<label class="check-row"><input type="checkbox" id="${id}"> ${esc(f.label)}</label>`;
        }
        if (f.type === "date") {
          return `<label>${esc(f.label)}<span class="inline-fields"><input type="date" id="${id}" value="${today()}"><input type="time" id="${id}-time" aria-label="Time (optional)"></span></label>`;
        }
        if (f.type === "date-only") {
          return `<label>${esc(f.label)}<input type="date" id="${id}" value="${today()}"></label>`;
        }
        if (f.type === "number") {
          return `<label>${esc(f.label)}<input type="number" step="0.01" inputmode="decimal" id="${id}"></label>`;
        }
        const multiline = f.field === "listing_description";
        return `<label>${esc(f.label)}${multiline ? `<textarea id="${id}" rows="4"></textarea>` : `<input id="${id}">`}</label>`;
      })
      .join("");
    openModal(
      `<h3>${esc(title)}</h3><div class="form-grid single">${inputs}</div><div class="feedback"></div>
       <div class="modal-actions">
         <button class="secondary-button" data-act="cancel">Cancel</button>
         <button class="primary-button" data-act="ok">Continue</button>
       </div>`,
      (body, close) => {
        body.querySelector('[data-act="cancel"]').addEventListener("click", () => close());
        body.querySelector('[data-act="ok"]').addEventListener("click", () => {
          const out = {};
          for (const f of missing) {
            const el = body.querySelector(`#mf-${f.field}`);
            if (f.type === "boolean") out[f.field] = el.checked;
            else if (f.type === "date") {
              const t = body.querySelector(`#mf-${f.field}-time`).value;
              out[f.field] = el.value ? (t ? `${el.value} ${t}:00` : el.value) : "";
            } else if (f.type === "number") out[f.field] = el.value === "" ? "" : num(el.value);
            else out[f.field] = el.value.trim();
          }
          const empty = missing.find((f) => (f.type === "boolean" ? !out[f.field] : String(out[f.field] ?? "").trim() === "" || out[f.field] === 0));
          if (empty) {
            body.querySelector(".feedback").innerHTML = `<div class="banner red">${esc(empty.label)} is needed.</div>`;
            return;
          }
          done = true;
          close();
          resolve(out);
        });
        const observer = new MutationObserver(() => {
          if (!body.isConnected) {
            observer.disconnect();
            if (!done) resolve(null);
          }
        });
        observer.observe(document.getElementById("modal-root"), { childList: true });
      }
    );
  });
}
