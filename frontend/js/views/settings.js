import { api } from "../api.js";
import { render as rerender, refreshSettings, setLockVisible } from "../app.js";
import { renderPinBoxes, readPinBoxes } from "../pin-input.js";
import { esc, num, toast, openModal, confirmDialog } from "../util.js";

const EBAY_PRESET = { personal: { percent: 0, fixed: 0 }, business: { percent: 12.8, fixed: 0.4 } };

function getTheme() {
  try {
    return localStorage.getItem("stc-theme") || "system";
  } catch (e) {
    return "system";
  }
}

function setTheme(value) {
  try {
    if (value === "system") localStorage.removeItem("stc-theme");
    else localStorage.setItem("stc-theme", value);
  } catch (e) {
    /* theme just won't persist */
  }
  if (value === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
}

export async function render(container) {
  const [s, auth] = await Promise.all([api.settings(), api.authStatus()]);
  const draft = JSON.parse(JSON.stringify(s));

  container.innerHTML = `
    <section class="card">
      <h2>General</h2>
      <div class="form-grid">
        <label>Currency symbol<input id="s-cur" maxlength="3" value="${esc(draft.currency_symbol)}"></label>
        <label>Theme<select id="s-theme">${["system", "light", "dark"].map((t) => `<option value="${t}" ${t === getTheme() ? "selected" : ""}>${t[0].toUpperCase() + t.slice(1)}</option>`).join("")}</select></label>
        <label class="check-row"><input type="checkbox" id="s-stale" ${draft.deadstock_enabled ? "checked" : ""}> Flag stale listings</label>
        <label>Stale after (days)<input id="s-days" type="number" min="1" value="${esc(draft.deadstock_days)}"></label>
      </div>
    </section>

    <section class="card">
      <h2>Platforms and fees</h2>
      <div class="segmented" id="s-account">
        <button data-acct="personal" class="${draft.account_type === "personal" ? "active" : ""}">Personal seller</button>
        <button data-acct="business" class="${draft.account_type === "business" ? "active" : ""}">Business seller</button>
      </div>
      <p class="muted small">Sets eBay's seller fee: private sellers pay nothing, business sellers pay the Final Value Fee. Vinted never charges sellers.</p>
      <div id="s-platforms"></div>
      <div class="inline-fields"><input id="s-newplat" placeholder="Add a platform"><button class="secondary-button" id="s-addplat">Add</button></div>
    </section>

    <section class="card">
      <h2>Delivery rates</h2>
      <div id="s-rates"></div>
      <div class="inline-fields"><input id="s-newcarrier" placeholder="Add a carrier"><button class="secondary-button" id="s-addcarrier">Add</button></div>
    </section>

    <section class="card">
      <h2>Price check links</h2>
      <p class="muted small"><code>{query}</code> in a link is replaced with the item name.</p>
      <div id="s-links"></div>
      <button class="secondary-button" id="s-addlink">Add link</button>
    </section>

    <div class="save-bar"><button class="primary-button" id="s-save">Save settings</button></div>

    <section class="card">
      <h2>PIN lock</h2>
      <p class="muted">${auth.pin_enabled ? "A PIN is set. The app asks for it on each new device or after you lock it." : "No PIN is set, so anyone who can reach the app can use it."}</p>
      <div class="button-row">
        <button class="secondary-button" id="s-setpin">${auth.pin_enabled ? "Change PIN" : "Set a PIN"}</button>
        ${auth.pin_enabled ? '<button class="link-button danger" id="s-clearpin">Remove PIN</button>' : ""}
      </div>
    </section>`;

  const $ = (sel) => container.querySelector(sel);

  const drawPlatforms = () => {
    $("#s-platforms").innerHTML = Object.entries(draft.platform_fees)
      .map(([name, pf]) => {
        const locked = name === "Vinted" || name === "eBay";
        return `<div class="fee-row" data-plat="${esc(name)}">
          <strong>${esc(name)}</strong>
          <label>Percent<input type="number" step="0.01" data-fee="percent" value="${pf.percent ?? 0}" ${locked ? "disabled" : ""}></label>
          <label>Fixed<input type="number" step="0.01" data-fee="fixed" value="${pf.fixed ?? 0}" ${locked ? "disabled" : ""}></label>
          <label class="span-note">Note<input data-fee="note" value="${esc(pf.note || "")}"></label>
          ${locked ? "" : `<button class="link-button danger" data-rmplat="${esc(name)}">Remove</button>`}
        </div>`;
      })
      .join("");
  };

  const drawRates = () => {
    $("#s-rates").innerHTML = Object.entries(draft.shipping_rates)
      .map(
        ([carrier, tiers]) => `<details class="carrier" data-carrier="${esc(carrier)}">
          <summary><strong>${esc(carrier)}</strong> <span class="muted small">${Object.keys(tiers).length} rates</span></summary>
          ${Object.entries(tiers)
            .map(([tier, price]) => `<div class="rate-row"><input data-tier-name value="${esc(tier)}" aria-label="Rate name"><input type="number" step="0.01" data-tier-price value="${price}" aria-label="Price"><button class="link-button danger" data-rmtier>Remove</button></div>`)
            .join("")}
          <div class="button-row"><button class="secondary-button small" data-addtier>Add rate</button><button class="link-button danger" data-rmcarrier>Remove carrier</button></div>
        </details>`
      )
      .join("");
  };

  const drawLinks = () => {
    $("#s-links").innerHTML = draft.price_check_links
      .map((l, i) => `<div class="rate-row link-edit" data-link="${i}"><input data-link-label value="${esc(l.label)}" placeholder="Label"><input data-link-url value="${esc(l.url)}" placeholder="https://…{query}"><button class="link-button danger" data-rmlink="${i}">Remove</button></div>`)
      .join("");
  };

  const readRates = () => {
    const out = {};
    container.querySelectorAll("details.carrier").forEach((d) => {
      const tiers = {};
      d.querySelectorAll(".rate-row").forEach((r) => {
        const name = r.querySelector("[data-tier-name]").value.trim();
        if (name) tiers[name] = num(r.querySelector("[data-tier-price]").value);
      });
      out[d.dataset.carrier] = tiers;
    });
    draft.shipping_rates = out;
  };

  const readLinks = () => {
    draft.price_check_links = [...container.querySelectorAll("[data-link]")]
      .map((r) => ({ label: r.querySelector("[data-link-label]").value.trim(), url: r.querySelector("[data-link-url]").value.trim() }))
      .filter((l) => l.label && l.url);
  };

  const applyAccount = () => {
    if (draft.platform_fees.eBay) Object.assign(draft.platform_fees.eBay, EBAY_PRESET[draft.account_type]);
    drawPlatforms();
  };

  drawPlatforms();
  drawRates();
  drawLinks();

  $("#s-theme").addEventListener("change", (e) => setTheme(e.target.value));
  $("#s-account").addEventListener("click", (e) => {
    if (!e.target.dataset.acct) return;
    draft.account_type = e.target.dataset.acct;
    container.querySelectorAll("#s-account button").forEach((b) => b.classList.toggle("active", b.dataset.acct === draft.account_type));
    applyAccount();
  });
  $("#s-platforms").addEventListener("input", (e) => {
    const row = e.target.closest("[data-plat]");
    const key = e.target.dataset.fee;
    if (!row || !key) return;
    draft.platform_fees[row.dataset.plat][key] = key === "note" ? e.target.value : num(e.target.value);
  });
  $("#s-platforms").addEventListener("click", (e) => {
    const name = e.target.dataset.rmplat;
    if (!name) return;
    delete draft.platform_fees[name];
    drawPlatforms();
  });
  $("#s-addplat").addEventListener("click", () => {
    const name = $("#s-newplat").value.trim();
    if (!name || draft.platform_fees[name]) return;
    draft.platform_fees[name] = { percent: 0, fixed: 0, note: "" };
    $("#s-newplat").value = "";
    drawPlatforms();
  });
  $("#s-rates").addEventListener("click", (e) => {
    const carrier = e.target.closest("details.carrier");
    if (!carrier) return;
    if (e.target.matches("[data-rmtier]")) {
      e.target.closest(".rate-row").remove();
    } else if (e.target.matches("[data-addtier]")) {
      readRates();
      draft.shipping_rates[carrier.dataset.carrier]["New rate"] = 0;
      drawRates();
      container.querySelector(`details.carrier[data-carrier="${CSS.escape(carrier.dataset.carrier)}"]`).open = true;
    } else if (e.target.matches("[data-rmcarrier]")) {
      readRates();
      delete draft.shipping_rates[carrier.dataset.carrier];
      drawRates();
    }
  });
  $("#s-addcarrier").addEventListener("click", () => {
    const name = $("#s-newcarrier").value.trim();
    readRates();
    if (!name || draft.shipping_rates[name]) return;
    draft.shipping_rates[name] = {};
    $("#s-newcarrier").value = "";
    drawRates();
  });
  $("#s-links").addEventListener("click", (e) => {
    if (e.target.dataset.rmlink === undefined) return;
    readLinks();
    draft.price_check_links.splice(Number(e.target.dataset.rmlink), 1);
    drawLinks();
  });
  $("#s-addlink").addEventListener("click", () => {
    readLinks();
    draft.price_check_links.push({ label: "", url: "" });
    drawLinks();
  });

  $("#s-save").addEventListener("click", async () => {
    readRates();
    readLinks();
    try {
      await api.saveSettings({
        currency_symbol: $("#s-cur").value.trim() || "£",
        deadstock_enabled: $("#s-stale").checked,
        deadstock_days: Math.max(1, Math.round(num($("#s-days").value)) || 14),
        account_type: draft.account_type,
        platform_fees: draft.platform_fees,
        shipping_rates: draft.shipping_rates,
        price_check_links: draft.price_check_links,
      });
      await refreshSettings();
      toast("Settings saved");
      rerender();
    } catch (err) {
      toast(err.message, "red");
    }
  });

  $("#s-setpin").addEventListener("click", () => {
    openModal(
      `<div class="pin-dialog"><h3>${auth.pin_enabled ? "Change PIN" : "Set a PIN"}</h3>
       <p class="muted">Choose 6 digits</p><div id="pin-a"></div>
       <p class="muted">Enter it again</p><div id="pin-b"></div>
       <div class="feedback"></div>
       <div class="modal-actions"><button class="secondary-button" data-close>Cancel</button><button class="primary-button" id="pin-go">Save PIN</button></div></div>`,
      (body, close) => {
        renderPinBoxes(body.querySelector("#pin-a"), { autofocus: true });
        renderPinBoxes(body.querySelector("#pin-b"));
        body.querySelector("[data-close]").addEventListener("click", close);
        body.querySelector("#pin-go").addEventListener("click", async () => {
          const a = readPinBoxes(body.querySelector("#pin-a"));
          const b = readPinBoxes(body.querySelector("#pin-b"));
          const fb = body.querySelector(".feedback");
          if (a.length !== 6) return (fb.innerHTML = '<div class="banner red">Enter all 6 digits.</div>');
          if (a !== b) return (fb.innerHTML = '<div class="banner red">The two PINs don\'t match.</div>');
          try {
            await api.setPin(a);
            close();
            setLockVisible(true);
            toast("PIN saved");
            rerender();
          } catch (err) {
            fb.innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
          }
        });
      }
    );
  });
  const clear = $("#s-clearpin");
  if (clear) {
    clear.addEventListener("click", async () => {
      if (!(await confirmDialog("Remove the PIN?", "Anyone who can reach the app will be able to use it.", { confirmLabel: "Remove", danger: true }))) return;
      await api.clearPin();
      setLockVisible(false);
      toast("PIN removed");
      rerender();
    });
  }
}
