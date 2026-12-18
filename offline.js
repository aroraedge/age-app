// Offline mode.
// - Every list the app loads is saved on this phone, so the app opens and shows the last
//   known jobs, tasks, notes and files with no signal.
// - Changes made with no signal (notes, clock in/out, task updates, photos, chat) are saved
//   in an "outbox" on the phone and sent, in order, as soon as the phone is back online.
// Status is broadcast as a "icr-sync" window event: { online, pending, syncing, failed }.

const DB_NAME = "icr-offline";
let dbp = null;
function db() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore("lists");
      d.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true });
      d.createObjectStore("blobs");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// ---------------------------------------------------------------- saved lists
export const listKey = (table, f) => table + "|" + JSON.stringify(f || {});
// Each list is saved under its exact query, and every row is also merged into one combined copy
// per table, so a query never run on this phone (e.g. a new date range) can still be answered offline.
export async function saveList(key, rows) {
  const table = key.split("|")[0];
  try {
    await tx("lists", "readwrite", async (s) => {
      s.put(rows, key);
      const all = (await req(s.get(table + "|*"))) || {};
      for (const r of rows || []) if (r && r.id) all[r.id] = r;
      s.put(all, table + "|*");
    });
  } catch (_) { /* storage blocked */ }
}
export async function loadList(key, f) {
  try {
    const exact = await tx("lists", "readonly", (s) => req(s.get(key)));
    if (exact !== undefined) return exact;
    const all = await tx("lists", "readonly", (s) => req(s.get(key.split("|")[0] + "|*")));
    if (!all) return undefined;
    let rows = Object.values(all).filter((r) => filterRow(r, f));
    if (f?.limit) rows = rows.slice(0, f.limit);
    return rows;
  } catch (_) { return undefined; }
}
function filterRow(r, f) {
  if (!matchesEq(r, f)) return false;
  for (const [k, v] of Object.entries(f?.gte || {})) if (!(r[k] >= v)) return false;
  for (const [k, v] of Object.entries(f?.lte || {})) if (!(r[k] <= v)) return false;
  return true;
}
export async function clearAll() {
  try { await tx("lists", "readwrite", (s) => s.clear()); await tx("outbox", "readwrite", (s) => s.clear()); await tx("blobs", "readwrite", (s) => s.clear()); } catch (_) { /* ignore */ }
  pendingCount = 0; emit();
}

// ---------------------------------------------------------------- outbox
let pendingCount = 0;
let syncing = false;
let failed = [];
export async function outbox() { try { return await tx("outbox", "readonly", (s) => req(s.getAll())); } catch (_) { return []; } }
export async function enqueue(op) {
  await tx("outbox", "readwrite", (s) => s.add({ ...op, at: new Date().toISOString() }));
  pendingCount = (await outbox()).length;
  emit();
}
async function drop(seq) { await tx("outbox", "readwrite", (s) => s.delete(seq)); }
export const hasPending = () => pendingCount > 0;
export async function saveBlob(path, blob) { await tx("blobs", "readwrite", (s) => s.put(blob, path)); }
export async function getBlob(path) { try { return await tx("blobs", "readonly", (s) => req(s.get(path))); } catch (_) { return undefined; } }
async function dropBlob(path) { try { await tx("blobs", "readwrite", (s) => s.delete(path)); } catch (_) { /* ignore */ } }

// Apply waiting changes on top of a saved list, so the screen shows what the person just did.
function matchesEq(row, f) {
  for (const [k, v] of Object.entries(f?.eq || {})) if (row[k] !== v) return false;
  for (const [k, v] of Object.entries(f?.in || {})) if (!v.includes(row[k])) return false;
  for (const k of f?.isNull || []) if (row[k] != null) return false;
  return true;
}
export function applyOutbox(table, f, rows, ops) {
  let out = [...(rows || [])];
  for (const op of ops) {
    if (op.table !== table) continue;
    if (op.kind === "insert" || op.kind === "upload") {
      for (const r of op.rows) if (matchesEq(r, f) && !out.some((x) => x.id === r.id)) out.push({ ...r, _pending: true });
    } else if (op.kind === "update") {
      out = out.map((r) => (Object.entries(op.match).every(([k, v]) => r[k] === v) ? { ...r, ...op.patch, _pending: true } : r));
    } else if (op.kind === "remove") {
      out = out.filter((r) => !Object.entries(op.match).every(([k, v]) => r[k] === v));
    }
  }
  // A waiting change can move a row in or out of this list (e.g. clocking out of "open" time logs).
  out = out.filter((r) => filterRow(r, f));
  if (f?.order) {
    const [col, asc] = [f.order[0], f.order[1] !== false];
    out.sort((a, b) => ((a[col] ?? "") < (b[col] ?? "") ? (asc ? -1 : 1) : (a[col] ?? "") > (b[col] ?? "") ? (asc ? 1 : -1) : 0));
  }
  return out;
}

// A failed request caused by no signal (rather than a real error like "permission denied").
export function isNetworkError(e) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const m = (e?.message || String(e || "")) + " " + (e?.name || "");
  return /Failed to fetch|NetworkError|Load failed|Network request failed|fetch failed|AuthRetryableFetchError|ERR_INTERNET|ERR_NETWORK|timed? ?out/i.test(m);
}
export const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

// Send everything waiting, oldest first. `run(op)` does the real request.
export async function flush(run) {
  if (syncing || isOffline()) return;
  const ops = await outbox();
  if (!ops.length) { pendingCount = 0; emit(); return; }
  syncing = true; emit();
  let sent = 0;
  try {
    for (const op of ops) {
      try {
        await run(op);
        await drop(op.seq);
        if (op.kind === "upload") await dropBlob(op.path);
        sent++;
      } catch (e) {
        if (isNetworkError(e)) break; // still no signal: try again later
        // A real error (e.g. no permission): don't block everything behind it.
        failed.push({ op, message: e?.message || "Couldn't sync" });
        await drop(op.seq);
        if (op.kind === "upload") await dropBlob(op.path);
      }
    }
  } finally {
    syncing = false;
    pendingCount = (await outbox()).length;
    emit({ sent });
  }
}
export function takeFailures() { const f = failed; failed = []; return f; }

function emit(extra = {}) {
  try {
    window.dispatchEvent(new CustomEvent("icr-sync", { detail: { online: !isOffline(), pending: pendingCount, syncing, failed: failed.length, ...extra } }));
  } catch (_) { /* ignore */ }
}
export async function refreshCount() { pendingCount = (await outbox()).length; emit(); return pendingCount; }
export const syncState = () => ({ online: !isOffline(), pending: pendingCount, syncing, failed: failed.length });
