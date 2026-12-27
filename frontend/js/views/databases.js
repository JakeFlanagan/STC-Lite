import { api } from "../api.js";
import { render as rerender, refreshDatabases, refreshSettings } from "../app.js";
import { esc, toast, openModal, confirmDialog, download } from "../util.js";

function size(bytes) {
  return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export async function render(container) {
  const [{ databases, active }, backups] = await Promise.all([api.databases(), api.backups()]);

  container.innerHTML = `
    <section class="card">
      <div class="section-head"><h2>Databases</h2><button class="primary-button" id="db-new">+ New database</button></div>
      <p class="muted small">Each database is its own SQLite file with its own items, expenses, templates and settings.</p>
      <ul class="plain db-list">${databases
        .map(
          (n) => `<li class="${n === active ? "active" : ""}">
            <span class="db-name">${esc(n)}${n === active ? ' <span class="badge green">active</span>' : ""}</span>
            <span class="row-actions">
              ${n === active ? "" : `<button class="secondary-button small" data-switch="${esc(n)}">Open</button><button class="link-button danger" data-delete="${esc(n)}">Delete</button>`}
            </span>
          </li>`
        )
        .join("")}</ul>
      <div class="button-row">
        <button class="secondary-button" id="db-export">Download ${esc(active)}.db</button>
        <button class="secondary-button" id="db-import">Import a .db file</button>
      </div>
    </section>

    <section class="card">
      <div class="section-head"><h2>Backups of ${esc(active)}</h2><button class="secondary-button" id="db-backup">Back up now</button></div>
      <p class="muted small">A backup is taken automatically once a day you use the app, and the last 30 daily ones are kept. Restoring saves the current state first, so a restore can be undone.</p>
      ${backups.length ? `<table class="data"><tbody>${backups
        .map(
          (b) => `<tr><td>${esc(b.file)}</td><td class="muted small">${esc(b.modified)}</td><td class="num muted small">${size(b.size)}</td>
            <td class="num"><button class="secondary-button small" data-restore="${esc(b.file)}">Restore</button> <button class="link-button danger" data-delbackup="${esc(b.file)}">Delete</button></td></tr>`
        )
        .join("")}</tbody></table>` : '<p class="muted">No backups yet.</p>'}
    </section>`;

  const afterChange = async () => {
    await refreshSettings();
    await refreshDatabases();
    rerender();
  };

  container.querySelector("#db-new").addEventListener("click", () => {
    openModal(
      `<h3>New database</h3><label>Name<input id="dbn-name" placeholder="e.g. clearout_2027"></label>
       <p class="muted small">Letters, numbers and underscores. Spaces become underscores.</p>
       <div class="feedback"></div>
       <div class="modal-actions"><button class="secondary-button" data-close>Cancel</button><button class="primary-button" id="dbn-go">Create</button></div>`,
      (body, close) => {
        body.querySelector("[data-close]").addEventListener("click", close);
        body.querySelector("#dbn-go").addEventListener("click", async () => {
          try {
            const res = await api.createDatabase(body.querySelector("#dbn-name").value);
            close();
            toast(`Created and opened ${res.name}`);
            afterChange();
          } catch (err) {
            body.querySelector(".feedback").innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
          }
        });
      }
    );
  });

  container.querySelector("#db-export").addEventListener("click", async () => {
    const resp = await fetch("/api/databases/export", { credentials: "same-origin" });
    download(`${active}.db`, await resp.blob());
  });

  container.querySelector("#db-import").addEventListener("click", () => {
    openModal(
      `<h3>Import a database</h3>
       <p class="muted small">Any .db file from Trading Companion Lite or Sole-Trader Companion.</p>
       <input type="file" id="dbi-file" accept=".db,.sqlite,.sqlite3,application/vnd.sqlite3">
       <label>Name<input id="dbi-name" placeholder="Defaults to the file name"></label>
       <div class="feedback"></div>
       <div class="modal-actions"><button class="secondary-button" data-close>Cancel</button><button class="primary-button" id="dbi-go">Import</button></div>`,
      (body, close) => {
        body.querySelector("[data-close]").addEventListener("click", close);
        body.querySelector("#dbi-go").addEventListener("click", async () => {
          const file = body.querySelector("#dbi-file").files[0];
          if (!file) {
            body.querySelector(".feedback").innerHTML = '<div class="banner red">Choose a file first.</div>';
            return;
          }
          try {
            const res = await api.importDatabase(file, body.querySelector("#dbi-name").value);
            close();
            toast(`Imported and opened ${res.name}`);
            afterChange();
          } catch (err) {
            body.querySelector(".feedback").innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
          }
        });
      }
    );
  });

  container.querySelector("#db-backup").addEventListener("click", async () => {
    const res = await api.backup();
    toast(`Backup saved: ${res.file}`);
    rerender();
  });

  container.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    try {
      if (b.dataset.switch) {
        await api.switchDatabase(b.dataset.switch);
        toast(`Opened ${b.dataset.switch}`);
        afterChange();
      } else if (b.dataset.delete) {
        if (!(await confirmDialog(`Delete ${b.dataset.delete}?`, "This deletes the database file and all of its backups. It can't be undone.", { confirmLabel: "Delete", danger: true }))) return;
        await api.deleteDatabase(b.dataset.delete);
        toast(`Deleted ${b.dataset.delete}`);
        afterChange();
      } else if (b.dataset.restore) {
        if (!(await confirmDialog("Restore this backup?", `${active} will be replaced with ${b.dataset.restore}. The current state is backed up first.`, { confirmLabel: "Restore" }))) return;
        await api.restore(b.dataset.restore);
        toast("Restored");
        afterChange();
      } else if (b.dataset.delbackup) {
        if (!(await confirmDialog("Delete backup?", b.dataset.delbackup, { confirmLabel: "Delete", danger: true }))) return;
        await api.deleteBackup(b.dataset.delbackup);
        rerender();
      }
    } catch (err) {
      toast(err.message, "red");
    }
  });
}
