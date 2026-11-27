import { api } from "../api.js";
import { render as rerender } from "../app.js";
import { esc, openModal, confirmDialog, copyText } from "../util.js";

export async function render(container) {
  const list = await api.templates();
  const groups = {};
  for (const t of list) (groups[t.category] = groups[t.category] || []).push(t);

  container.innerHTML = `
    <section class="card">
      <div class="section-head"><h2>Listing templates</h2><button class="primary-button" id="tp-add">+ New template</button></div>
      <p class="muted small">Reusable description text, grouped by category. Insert one from the item editor or copy it straight into a listing.</p>
      ${list.length ? "" : '<p class="muted">No templates yet.</p>'}
      ${Object.entries(groups)
        .map(
          ([cat, items]) => `
        <h3>${esc(cat)}</h3>
        <div class="template-list">${items
          .map(
            (t) => `<article class="template">
              <pre>${esc(t.text)}</pre>
              <div class="button-row">
                <button class="secondary-button small" data-copy="${t.id}">Copy</button>
                <button class="link-button" data-edit="${t.id}">Edit</button>
              </div>
            </article>`
          )
          .join("")}</div>`
        )
        .join("")}
    </section>`;

  const byId = (id) => list.find((t) => String(t.id) === String(id));
  container.querySelector("#tp-add").addEventListener("click", () => dialog(null, Object.keys(groups)));
  container.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.copy) copyText(byId(b.dataset.copy).text);
    if (b.dataset.edit) dialog(byId(b.dataset.edit), Object.keys(groups));
  });
}

function dialog(existing, categories) {
  const t = existing || { category: "", text: "" };
  openModal(
    `<h3>${existing ? "Edit template" : "New template"}</h3>
     <label>Category<input id="tp-cat" list="tp-cats" value="${esc(t.category)}"></label>
     <datalist id="tp-cats">${categories.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
     <label>Text<textarea id="tp-text" rows="10">${esc(t.text)}</textarea></label>
     <div class="feedback"></div>
     <div class="modal-actions">
       ${existing ? '<button class="danger-button" id="tp-del">Delete</button>' : ""}
       <span class="spacer"></span>
       <button class="secondary-button" data-close>Cancel</button>
       <button class="primary-button" id="tp-save">Save</button>
     </div>`,
    (body, close) => {
      body.querySelector("[data-close]").addEventListener("click", close);
      body.querySelector("#tp-save").addEventListener("click", async () => {
        const data = { category: body.querySelector("#tp-cat").value, text: body.querySelector("#tp-text").value };
        try {
          if (existing) await api.updateTemplate(existing.id, data);
          else await api.createTemplate(data);
          close();
          rerender();
        } catch (err) {
          body.querySelector(".feedback").innerHTML = `<div class="banner red">${esc(err.message)}</div>`;
        }
      });
      if (existing) {
        body.querySelector("#tp-del").addEventListener("click", async () => {
          if (!(await confirmDialog("Delete template?", "This can't be undone.", { confirmLabel: "Delete", danger: true }))) return;
          await api.deleteTemplate(existing.id);
          close();
          rerender();
        });
      }
    }
  );
}
