import { api, setLockedHandler } from "./api.js";
import { renderPinBoxes, readPinBoxes, clearPinBoxes } from "./pin-input.js";
import { state, esc, toast } from "./util.js";
import * as dashboard from "./views/dashboard.js";
import * as inventory from "./views/inventory.js";
import * as calculator from "./views/calculator.js";
import * as platforms from "./views/platforms.js";
import * as tax from "./views/tax.js";
import * as templates from "./views/templates.js";
import * as databases from "./views/databases.js";
import * as settings from "./views/settings.js";

const VIEWS = { dashboard, inventory, calculator, platforms, tax, templates, databases, settings };

const view = document.getElementById("view");
const topbar = document.getElementById("topbar");
const dbSelect = document.getElementById("db-select");
const lockButton = document.getElementById("lock-button");

let renderToken = 0;

function currentRoute() {
  const [name, ...rest] = location.hash.replace(/^#\/?/, "").split("/");
  return { name: VIEWS[name] ? name : "dashboard", args: rest };
}

export async function refreshSettings() {
  state.settings = await api.settings();
}

export async function refreshDatabases() {
  const { databases: names, active } = await api.databases();
  dbSelect.innerHTML = names.map((n) => `<option value="${esc(n)}" ${n === active ? "selected" : ""}>${esc(n)}</option>`).join("");
  state.activeDb = active;
  return { names, active };
}

export async function render() {
  const token = ++renderToken;
  const { name, args } = currentRoute();
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("active", a.dataset.view === name));
  view.innerHTML = '<div class="loading">Loading…</div>';
  try {
    const container = document.createElement("div");
    await VIEWS[name].render(container, args);
    if (token !== renderToken) return;
    view.replaceChildren(container);
  } catch (err) {
    if (token !== renderToken || err.status === 401) return;
    view.innerHTML = `<div class="banner red">Couldn't load this page: ${esc(err.message)}</div>`;
  }
}

dbSelect.addEventListener("change", async () => {
  try {
    await api.switchDatabase(dbSelect.value);
    await refreshSettings();
    await refreshDatabases();
    toast(`Switched to ${dbSelect.value}`);
    render();
  } catch (err) {
    toast(err.message, "red");
  }
});

lockButton.addEventListener("click", async () => {
  await api.lock();
  showLock();
});

window.addEventListener("hashchange", render);

function showLock() {
  topbar.hidden = true;
  view.innerHTML = `
    <div class="lock-screen">
      <img src="icons/Icon-192.png" alt="" width="72" height="72">
      <h2>Trading Companion Lite</h2>
      <p class="muted">Enter your PIN</p>
      <div id="lock-boxes"></div>
      <div id="lock-feedback" class="feedback"></div>
      <p><a href="#" id="lock-forgot">Forgot PIN?</a></p>
    </div>`;
  const boxes = view.querySelector("#lock-boxes");
  const feedback = view.querySelector("#lock-feedback");
  const submit = async () => {
    try {
      await api.unlock(readPinBoxes(boxes));
      boot();
    } catch (err) {
      feedback.innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
      clearPinBoxes(boxes);
    }
  };
  renderPinBoxes(boxes, { autofocus: true, onComplete: submit, onEnter: submit });
  view.querySelector("#lock-forgot").addEventListener("click", (e) => {
    e.preventDefault();
    feedback.innerHTML = `
      <p class="muted small">Enter the PIN_RESET_KEY set on the server to clear the PIN.</p>
      <div class="inline-fields"><input type="password" id="reset-key" placeholder="Reset key"><button class="secondary-button" id="reset-go">Reset</button></div>`;
    feedback.querySelector("#reset-go").addEventListener("click", async () => {
      try {
        await api.resetPin(feedback.querySelector("#reset-key").value);
        toast("PIN cleared. Set a new one in Settings.");
        boot();
      } catch (err) {
        toast(err.message, "red");
      }
    });
  });
}

setLockedHandler(showLock);

async function boot() {
  try {
    const status = await api.authStatus();
    if (status.pin_enabled && !status.unlocked) {
      showLock();
      return;
    }
    lockButton.hidden = !status.pin_enabled;
    await Promise.all([refreshSettings(), refreshDatabases()]);
    topbar.hidden = false;
    render();
  } catch (err) {
    view.innerHTML = `<div class="banner red">Couldn't reach the server: ${esc(err.message)}</div>`;
  }
}

export function setLockVisible(on) {
  lockButton.hidden = !on;
}

boot();
