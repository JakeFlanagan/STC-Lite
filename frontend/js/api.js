// Thin fetch wrapper. Errors carry the HTTP status and the parsed body so
// callers can react to things like missing_fields.

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

let onLocked = () => {};
export function setLockedHandler(fn) {
  onLocked = fn;
}

async function request(path, { method = "GET", body, form } = {}) {
  const opts = { method, credentials: "same-origin", headers: {} };
  if (form) {
    opts.body = form;
  } else if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const resp = await fetch(path, opts);
  const isJson = (resp.headers.get("Content-Type") || "").includes("application/json");
  const data = isJson ? await resp.json().catch(() => ({})) : await resp.text();
  if (!resp.ok) {
    if (resp.status === 401 && data && data.error === "locked" && !path.startsWith("/api/auth/")) onLocked();
    const message = (data && data.error) || `Request failed (${resp.status})`;
    throw new ApiError(message, resp.status, data);
  }
  return data;
}

const get = (p) => request(p);
const post = (p, body) => request(p, { method: "POST", body: body ?? {} });
const put = (p, body) => request(p, { method: "PUT", body });
const del = (p) => request(p, { method: "DELETE" });

export const api = {
  authStatus: () => get("/api/auth/status"),
  unlock: (pin) => post("/api/auth/unlock", { pin }),
  lock: () => post("/api/auth/lock"),
  setPin: (pin) => post("/api/auth/pin", { pin }),
  clearPin: () => del("/api/auth/pin"),
  resetPin: (reset_key) => post("/api/auth/reset", { reset_key }),

  items: () => get("/api/items"),
  item: (id) => get(`/api/items/${id}`),
  createItem: (data) => post("/api/items", data),
  updateItem: (id, data) => put(`/api/items/${id}`, data),
  deleteItem: (id) => del(`/api/items/${id}`),
  undeleteItem: (id) => post(`/api/items/${id}/undelete`),
  advanceItem: (id, fields) => post(`/api/items/${id}/advance`, fields || {}),
  setPaidDate: (id, paid_date) => post(`/api/items/${id}/paid-date`, { paid_date }),
  relistPlatforms: (id) => post(`/api/items/${id}/relist-platforms`),
  resetRelisted: (id) => post(`/api/items/${id}/reset-relisted`),
  itemLog: (id) => get(`/api/items/${id}/log`),
  addLog: (id, note) => post(`/api/items/${id}/log`, { note }),
  priceHistory: (id) => get(`/api/items/${id}/prices`),
  saleHistory: (id) => get(`/api/items/${id}/sales`),
  updateSale: (id, saleId, cost) => put(`/api/items/${id}/sales/${saleId}`, { return_shipping_cost: cost }),
  batchUpdate: (ids, updates) => post("/api/items/batch", { ids, updates }),
  importItems: (content) => post("/api/items/import", { content }),

  stats: () => get("/api/stats"),
  platforms: () => get("/api/platforms"),
  tax: (from, to) => get(`/api/tax?from=${encodeURIComponent(from || "")}&to=${encodeURIComponent(to || "")}`),

  expenses: () => get("/api/expenses"),
  createExpense: (d) => post("/api/expenses", d),
  updateExpense: (id, d) => put(`/api/expenses/${id}`, d),
  deleteExpense: (id) => del(`/api/expenses/${id}`),

  templates: () => get("/api/templates"),
  createTemplate: (d) => post("/api/templates", d),
  updateTemplate: (id, d) => put(`/api/templates/${id}`, d),
  deleteTemplate: (id) => del(`/api/templates/${id}`),

  settings: () => get("/api/settings"),
  saveSettings: (d) => put("/api/settings", d),

  databases: () => get("/api/databases"),
  createDatabase: (name) => post("/api/databases", { name }),
  switchDatabase: (name) => post("/api/databases/switch", { name }),
  deleteDatabase: (name) => del(`/api/databases/${encodeURIComponent(name)}`),
  backup: () => post("/api/databases/backup"),
  backups: () => get("/api/databases/backups"),
  restore: (file) => post("/api/databases/restore", { file }),
  deleteBackup: (file) => del(`/api/databases/backups/${encodeURIComponent(file)}`),
  importDatabase: (file, name) => {
    const form = new FormData();
    form.append("file", file);
    if (name) form.append("name", name);
    return request("/api/databases/import", { method: "POST", form });
  },
};
