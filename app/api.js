// Data layer. Talks to Supabase when configured, otherwise runs a local
// demo database stored on this device so the app can be tried instantly.
import { CONFIG } from "./config.js";
import * as OFF from "./offline.js";

export const DEMO = !CONFIG.SUPABASE_URL;
let sb = null;

const uuid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  }));

export async function initApi() {
  if (DEMO) { demoEnsureSeed(); return; }
  // supabase-js is hosted inside the app (vendor/), pinned to one checked version, so no outside
  // site can change the code that handles sign-in, and the app can start with no signal.
  if (!window.supabase) await new Promise((res, rej) => {
    const el = document.createElement("script");
    el.src = "vendor/supabase-2.120.0.js";
    el.onload = res; el.onerror = () => rej(new Error("Couldn't load the app. Check your signal and reopen ICR."));
    document.head.appendChild(el);
  });
  const { createClient } = window.supabase;
  sb = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
}

// ------------------------------------------------------------------ auth
export const auth = {
  async session() {
    if (DEMO) return demoGet("session");
    const { data } = await sb.auth.getSession();
    return data.session ? { user_id: data.session.user.id, email: data.session.user.email } : null;
  },
  onChange(cb) {
    if (DEMO) return () => {};
    const { data } = sb.auth.onAuthStateChange((_e, s) => cb(s ? { user_id: s.user.id, email: s.user.email } : null));
    return () => data.subscription.unsubscribe();
  },
  async signIn(email, password) {
    if (DEMO) throw new Error("Demo mode: use the demo buttons below.");
    const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
    if (error) throw error;
  },
  async signUp(full_name, email, password) {
    if (DEMO) throw new Error("Demo mode: use the demo buttons below.");
    const { data, error } = await sb.auth.signUp({
      email: email.trim(), password,
      options: { data: { full_name }, emailRedirectTo: location.origin + location.pathname },
    });
    if (error) throw error;
    return { needsConfirm: !data.session };
  },
  async resetPassword(email) {
    if (DEMO) return;
    const { error } = await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: location.origin + location.pathname });
    if (error) throw error;
  },
  async updatePassword(password) {
    if (DEMO) return;
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
  },
  async signOut() {
    const waiting = await OFF.refreshCount();
    if (waiting) throw new Error(`${waiting} ${waiting === 1 ? "change is" : "changes are"} still waiting to sync. Get signal first, then sign out.`);
    await OFF.clearAll(); // don't leave job info on a shared phone
    if (DEMO) { demoSet("session", null); return; }
    await sb.auth.signOut();
  },
  demoSignIn(role) {
    const db = demoDb();
    const p = db.profiles.find((x) => x.role === role && x.status === "active");
    demoSet("session", { user_id: p.id, email: p.email });
  },
};

// ------------------------------------------------------------- generic CRUD
// filters: { eq:{col:val}, in:{col:[...]}, gte:{col:val}, lte:{col:val}, isNull:[col], order:[col, asc] }
async function rawList(table, f) {
  if (DEMO) return demoList(table, f);
  let q = sb.from(table).select("*");
  for (const [k, v] of Object.entries(f.eq || {})) q = q.eq(k, v);
  for (const [k, v] of Object.entries(f.in || {})) q = q.in(k, v);
  for (const [k, v] of Object.entries(f.gte || {})) q = q.gte(k, v);
  for (const [k, v] of Object.entries(f.lte || {})) q = q.lte(k, v);
  for (const k of f.isNull || []) q = q.is(k, null);
  if (f.order) q = q.order(f.order[0], { ascending: f.order[1] !== false });
  if (f.limit) q = q.limit(f.limit);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}
async function rawInsert(table, arr) {
  if (DEMO) return demoInsert(table, arr);
  const { data, error } = await sb.from(table).insert(arr).select();
  if (error) throw error;
  return data;
}
async function rawUpdate(table, match, patch) {
  if (DEMO) return demoUpdate(table, match, patch);
  let q = sb.from(table).update(patch);
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v);
  const { data, error } = await q.select();
  if (error) throw error;
  return data;
}
async function rawRemove(table, match) {
  if (DEMO) return demoRemove(table, match);
  let q = sb.from(table).delete();
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v);
  const { error } = await q;
  if (error) throw error;
}

// ------------------------------------------------------------- offline mode
// Field work that can be done with no signal; it's saved on the phone and sent when back online.
const OFFLINE_TABLES = new Set(["notes", "time_logs", "tasks", "task_assignments", "photos", "messages"]);
const OFFLINE_MSG = "You're offline. This needs signal. Try again when you're back online.";
const canQueue = (table) => OFFLINE_TABLES.has(table);
const mustQueue = (table) => canQueue(table) && (OFF.isOffline() || OFF.hasPending());

async function cachedList(table, f, key) {
  const rows = await OFF.loadList(key, f);
  const ops = await OFF.outbox();
  if (rows === undefined && !ops.some((o) => o.table === table)) throw new Error("You're offline and this hasn't been opened on this phone yet.");
  return OFF.applyOutbox(table, f, rows || [], ops);
}
async function queueInsert(table, arr) {
  const now = new Date().toISOString();
  // Times the server would normally fill in are recorded now, when the person actually tapped.
  const extra = table === "time_logs" ? { arrived_at: now } : {};
  const rows = arr.map((r) => ({ id: uuid(), created_at: now, ...extra, ...r }));
  await OFF.enqueue({ kind: "insert", table, rows });
  return rows;
}
// Does one waiting change for real (used when the phone is back online).
async function runOp(op) {
  if (op.kind === "insert") {
    try { await rawInsert(op.table, op.rows); }
    catch (e) { if (!/duplicate key|already exists/i.test(e?.message || "")) throw e; } // it already got through
  } else if (op.kind === "update") await rawUpdate(op.table, op.match, op.patch);
  else if (op.kind === "remove") await rawRemove(op.table, op.match);
  else if (op.kind === "upload") {
    const row = op.rows[0];
    if (!DEMO) {
      const blob = await OFF.getBlob(op.path);
      if (!blob) throw new Error(`“${row.file_name}” was lost before it could upload.`);
      const { error } = await sb.storage.from("job-photos").upload(op.path, blob, { contentType: row.mime });
      if (error && !/already exists|duplicate/i.test(error.message || "")) throw error;
    }
    try { await rawInsert("photos", [row]); }
    catch (e) { if (!/duplicate key|already exists/i.test(e?.message || "")) throw e; }
  }
}
let syncStarted = false;
// Sends waiting changes when the phone is back online (and every 20 s while any are waiting).
export function startSync(onSynced, onFailed) {
  if (syncStarted) return;
  syncStarted = true;
  const go = async () => {
    await OFF.flush(runOp);
    const failed = OFF.takeFailures();
    if (failed.length && onFailed) onFailed(failed);
  };
  window.addEventListener("icr-sync", (e) => { if (e.detail?.sent > 0 && onSynced) onSynced(); });
  window.addEventListener("online", go);
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && go());
  setInterval(() => OFF.hasPending() && go(), 20000);
  OFF.refreshCount().then(go);
}
export const syncNow = () => OFF.flush(runOp);
export const syncState = OFF.syncState;
const needOnline = () => { if (OFF.isOffline()) throw new Error(OFFLINE_MSG); };

// ------------------------------------------------------------- generic CRUD
// filters: { eq:{col:val}, in:{col:[...]}, gte:{col:val}, lte:{col:val}, isNull:[col], order:[col, asc] }
// Every list is saved on the phone; with no signal the saved copy is shown (plus waiting changes).
export async function list(table, f = {}) {
  const key = OFF.listKey(table, f);
  if (OFF.isOffline()) return cachedList(table, f, key);
  try {
    const data = await rawList(table, f);
    OFF.saveList(key, data);
    return OFF.hasPending() ? OFF.applyOutbox(table, f, data, await OFF.outbox()) : data;
  } catch (e) {
    if (OFF.isNetworkError(e)) return cachedList(table, f, key);
    throw e;
  }
}

export async function insert(table, rows) {
  const arr = Array.isArray(rows) ? rows : [rows];
  if (mustQueue(table)) return queueInsert(table, arr);
  if (OFF.isOffline()) throw new Error(OFFLINE_MSG);
  try { return await rawInsert(table, arr); }
  catch (e) { if (canQueue(table) && OFF.isNetworkError(e)) return queueInsert(table, arr); throw e; }
}

export async function update(table, match, patch) {
  const queue = async () => { await OFF.enqueue({ kind: "update", table, match, patch }); return [{ ...match, ...patch }]; };
  if (mustQueue(table)) return queue();
  if (OFF.isOffline()) throw new Error(OFFLINE_MSG);
  try { return await rawUpdate(table, match, patch); }
  catch (e) { if (canQueue(table) && OFF.isNetworkError(e)) return queue(); throw e; }
}

export async function remove(table, match) {
  const queue = () => OFF.enqueue({ kind: "remove", table, match });
  if (mustQueue(table)) return queue();
  if (OFF.isOffline()) throw new Error(OFFLINE_MSG);
  try { return await rawRemove(table, match); }
  catch (e) { if (canQueue(table) && OFF.isNetworkError(e)) return queue(); throw e; }
}

// ---------------------------------------------------------------- photos
async function shrinkImage(file, max = 1600, quality = 0.82) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bitmap.width * scale);
  c.height = Math.round(bitmap.height * scale);
  c.getContext("2d").drawImage(bitmap, 0, 0, c.width, c.height);
  return await new Promise((res) => c.toBlob((b) => res(b || file), "image/jpeg", quality));
}

// Uploads a photo or PDF into one of a job's folders (icr | design | photos).
export const isPdf = (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name || "");
export const isImage = (f) => (f.type || "").startsWith("image/") || /\.(jpe?g|png|heic|heif|webp|gif)$/i.test(f.name || "");
const MAX_PDF_MB = 25;

export async function uploadFile(jobId, userId, file, { folder = "photos", caption = "", task_id = null } = {}) {
  const pdf = isPdf(file);
  if (!pdf && !isImage(file)) throw new Error(`“${file.name}” isn't a photo or PDF.`);
  if (pdf && file.size > MAX_PDF_MB * 1024 * 1024) throw new Error(`“${file.name}” is over ${MAX_PDF_MB} MB.`);
  const blob = pdf ? file : await shrinkImage(file, DEMO ? 900 : 1600, DEMO ? 0.7 : 0.82);
  const mime = pdf ? "application/pdf" : "image/jpeg";
  const file_name = (file.name || (pdf ? "document.pdf" : "photo.jpg")).slice(0, 120);
  const meta = { job_id: jobId, user_id: userId, caption, folder, file_name, mime, size: blob.size, task_id: task_id || null };
  if (DEMO) {
    if (pdf && blob.size > 3 * 1024 * 1024) throw new Error("Demo mode only keeps PDFs under 3 MB.");
    const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
    if (OFF.isOffline() || OFF.hasPending()) return queueUpload(dataUrl, blob, { ...meta, path: dataUrl });
    return demoInsert("photos", [{ ...meta, path: dataUrl }]);
  }
  const path = `${userId}/${jobId}/${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${pdf ? "pdf" : "jpg"}`;
  // No signal: keep the file on the phone and upload it automatically when back online.
  if (OFF.isOffline() || OFF.hasPending()) return queueUpload(path, blob, { ...meta, path });
  // Upload the file itself (retry a couple of times on a weak signal).
  try {
    await retry(async () => {
      const { error } = await sb.storage.from("job-photos").upload(path, blob, { contentType: mime });
      if (error && !/already exists|duplicate/i.test(error.message || "")) throw error;
    });
  } catch (e) {
    if (OFF.isNetworkError(e)) return queueUpload(path, blob, { ...meta, path });
    throw e;
  }
  // Save its record. If that can't be saved, the file would be invisible, so retry,
  // and only then clean up and report a clear error instead of a "silent" upload.
  try {
    const rows = await retry(() => insert("photos", { ...meta, path }));
    if (!rows?.length) throw new Error("not saved");
    return rows;
  } catch (err) {
    await sb.storage.from("job-photos").remove([path]).catch(() => {});
    throw new Error(`“${file_name}” didn't finish saving. Check your signal and try again.${err?.message && !/not saved/.test(err.message) ? " (" + err.message + ")" : ""}`);
  }
}

async function queueUpload(path, blob, row) {
  const full = { id: uuid(), created_at: new Date().toISOString(), ...row };
  await OFF.saveBlob(path, blob);
  await OFF.enqueue({ kind: "upload", table: "photos", path, rows: [full] });
  return [full];
}

// Retries a network step that failed for a temporary reason (weak signal, app just woke up).
const PERMANENT = /row-level security|permission|violates|invalid input|not found|too large|exceeded/i;
export async function retry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) {
      last = e;
      if (PERMANENT.test(e?.message || "") || OFF.isOffline()) throw e;
      if (sb) await sb.auth.getSession().catch(() => {}); // refreshes an expired sign-in
      await new Promise((r) => setTimeout(r, 700 * (i + 1) * (i + 1)));
    }
  }
  throw last;
}
export const uploadPhoto = (jobId, userId, file, caption) => uploadFile(jobId, userId, file, { folder: "photos", caption });

const urlCache = new Map();
export async function photoUrls(paths) {
  if (DEMO) return Object.fromEntries(paths.map((p) => [p, p]));
  // Files still waiting to upload are shown from the phone itself.
  for (const p of paths) {
    if (urlCache.has(p)) continue;
    const blob = await OFF.getBlob(p);
    if (blob) urlCache.set(p, URL.createObjectURL(blob));
  }
  const need = paths.filter((p) => !urlCache.has(p));
  if (need.length && !OFF.isOffline()) {
    try {
      const { data } = await sb.storage.from("job-photos").createSignedUrls(need, 60 * 60 * 6);
      (data || []).forEach((d) => d.signedUrl && urlCache.set(d.path, d.signedUrl));
    } catch (_) { /* no signal: show what we have */ }
  }
  return Object.fromEntries(paths.map((p) => [p, urlCache.get(p)]));
}

// Deleting a file moves it to "Recently deleted"; nothing is removed for good unless a boss
// empties it from there. (Before database update 07 is run, this falls back to the old delete.)
const noTrashColumn = (e) => /deleted_at|deleted_by/.test(e?.message || "") && /column|schema/i.test(e?.message || "");
export async function deletePhoto(photo, me) {
  try {
    await update("photos", { id: photo.id }, { deleted_at: new Date().toISOString(), deleted_by: me || null });
  } catch (e) {
    if (!noTrashColumn(e)) throw e;
    await purgePhoto(photo);
  }
}
export const restorePhoto = (photo) => update("photos", { id: photo.id }, { deleted_at: null, deleted_by: null });
export async function purgePhoto(photo) {
  await remove("photos", { id: photo.id });
  if (!DEMO) await sb.storage.from("job-photos").remove([photo.path]);
}

// ---------------------------------------------------------- estimates
export async function uploadEstimateFile(userId, file) {
  needOnline();
  const pdf = isPdf(file);
  if (!pdf && !isImage(file)) throw new Error(`“${file.name}” isn't a PDF or photo.`);
  if (file.size > MAX_PDF_MB * 1024 * 1024) throw new Error(`“${file.name}” is over ${MAX_PDF_MB} MB.`);
  const blob = pdf ? file : await shrinkImage(file, 1600, 0.82);
  if (DEMO) {
    if (blob.size > 3 * 1024 * 1024) throw new Error("Demo mode only keeps files under 3 MB.");
    const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
    return { file_path: dataUrl, file_name: file.name || "Estimate.pdf" };
  }
  const path = `${userId}/estimates/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${pdf ? "pdf" : "jpg"}`;
  const { error } = await sb.storage.from("job-photos").upload(path, blob, { contentType: pdf ? "application/pdf" : "image/jpeg" });
  if (error) throw error;
  return { file_path: path, file_name: (file.name || "Estimate.pdf").slice(0, 120) };
}

export async function approveEstimate(id, me) {
  needOnline();
  if (DEMO) return demoApproveEstimate(id, me);
  const { data, error } = await sb.rpc("approve_estimate", { estimate_id: id });
  if (error) throw error;
  return data;
}

export async function addEstimateVersion(estimateId, me, { file_path = null, file_name = null, amount = null, note = null }) {
  needOnline();
  if (DEMO) return demoAddEstimateVersion(estimateId, me, { file_path, file_name, amount, note });
  const { data, error } = await sb.rpc("add_estimate_version", {
    estimate_id: estimateId, p_file_path: file_path, p_file_name: file_name, p_amount: amount, p_note: note,
  });
  if (error) throw error;
  return data;
}

// ---------------------------------------------------------- profile photos
export async function uploadAvatar(userId, file) {
  needOnline();
  if (!isImage(file)) throw new Error("Pick a photo.");
  // square-crop to 320px
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("Couldn't read that photo.");
  const side = Math.min(bitmap.width, bitmap.height);
  const c = document.createElement("canvas"); c.width = c.height = 320;
  c.getContext("2d").drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 320, 320);
  const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));
  let url;
  if (DEMO) {
    url = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
  } else {
    const path = `${userId}/avatar-${Date.now()}.jpg`;
    // Each photo gets a new file name, so no "replace" permission is needed.
    const { error } = await sb.storage.from("avatars").upload(path, blob, { contentType: "image/jpeg", upsert: false });
    if (error) throw new Error(/row-level security|permission|unauthorized|not allowed/i.test(error.message || "")
      ? "Profile photos aren't enabled yet. A boss needs to run the profile-photo database update."
      : error.message || "Upload failed");
    url = sb.storage.from("avatars").getPublicUrl(path).data.publicUrl;
  }
  await update("profiles", { id: userId }, { avatar_url: url });
  return url;
}

// ---------------------------------------------------------- chat (live)
export function subscribeMessages(onChange) {
  if (DEMO) {
    const t = setInterval(onChange, 3000);
    return () => clearInterval(t);
  }
  const ch = sb.channel("team-chat")
    .on("postgres_changes", { event: "*", schema: "public", table: "messages" }, () => onChange())
    .subscribe();
  const t = setInterval(onChange, 20000); // safety net if live updates are off
  return () => { clearInterval(t); sb.removeChannel(ch); };
}

// ---------------------------------------------------------- notifications
export async function sendPush({ title, body, target, job_id, user_ids }, me, everyoneIds) {
  needOnline();
  if (DEMO) {
    let recipients = everyoneIds;
    if (target === "users") recipients = user_ids;
    if (target === "job") {
      const db = demoDb();
      const job = db.jobs.find((j) => j.id === job_id);
      recipients = [...new Set([...db.job_members.filter((m) => m.job_id === job_id && m.status === "approved").map((m) => m.user_id), job?.created_by].filter(Boolean))];
    }
    demoInsert("notifications", [{ title, body, job_id: job_id || null, kind: "message", recipients, created_by: me }]);
    return { recipients: recipients.length, devices: 0 };
  }
  const { data, error } = await sb.functions.invoke("send-push", { body: { title, body, target, job_id, user_ids } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch (_) { /* keep */ }
    throw new Error(msg);
  }
  return data;
}

const b64ToBytes = (b64) => {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
};

export function pushSupport() {
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  return { supported, standalone, ios, needsInstall: ios && !standalone, permission: "Notification" in window ? Notification.permission : "unsupported" };
}

export async function pushStatus() {
  const s = pushSupport();
  if (!s.supported) return { ...s, subscribed: false };
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return { ...s, subscribed: !!sub };
}

export async function enablePush(userId) {
  const s = pushSupport();
  if (s.needsInstall) throw new Error("On iPhone, add the app to your Home Screen first, then open it from there.");
  if (!s.supported) throw new Error("This browser doesn't support notifications.");
  if (DEMO) throw new Error("Demo preview: notifications switch on once the app is live on your phones.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications were blocked. Turn them on in your phone's settings for this app.");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(CONFIG.VAPID_PUBLIC_KEY) });
  const j = sub.toJSON();
  if (DEMO) return true;
  const existing = await list("push_subscriptions", { eq: { endpoint: j.endpoint } });
  if (!existing.length) await insert("push_subscriptions", { user_id: userId, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth });
  return true;
}

// ================================================================== DEMO
const DKEY = "icr-demo-v3";
function demoDb() { try { return JSON.parse(localStorage.getItem(DKEY)) || {}; } catch (_) { return memoryDb; } }
let memoryDb = {};
function demoSave(db) { memoryDb = db; try { localStorage.setItem(DKEY, JSON.stringify(db)); } catch (_) { /* storage full or blocked */ } }
function demoGet(k) { return demoDb()["_" + k] ?? null; }
function demoSet(k, v) { const db = demoDb(); db["_" + k] = v; demoSave(db); }

function matches(row, f) {
  for (const [k, v] of Object.entries(f.eq || {})) if (row[k] !== v) return false;
  for (const [k, v] of Object.entries(f.in || {})) if (!v.includes(row[k])) return false;
  for (const [k, v] of Object.entries(f.gte || {})) if (!(row[k] >= v)) return false;
  for (const [k, v] of Object.entries(f.lte || {})) if (!(row[k] <= v)) return false;
  for (const k of f.isNull || []) if (row[k] != null) return false;
  return true;
}
function demoList(table, f) {
  const db = demoDb();
  let rows = (db[table] || []).filter((r) => matches(r, f));
  if (table === "estimates" || table === "estimate_versions" || table === "estimate_notes" || table === "estimate_items" || table === "estimate_payments") {
    const me = db._session?.user_id;
    if (db.profiles.find((p) => p.id === me)?.role !== "boss") rows = [];
  }
  if (table === "photos" && db.profiles.find((p) => p.id === db._session?.user_id)?.role !== "boss") {
    rows = rows.filter((r) => r.folder !== "estimates"); // crew never see estimate files
  }
  if (table === "events") {
    const me = db._session?.user_id;
    rows = rows.filter((e) => !e.private || e.created_by === me);
  }
  if (table === "notifications") {
    const me = db._session?.user_id;
    const boss = db.profiles.find((p) => p.id === me)?.role === "boss";
    rows = rows.filter((n) => boss || n.recipients.includes(me));
  }
  if (f.order) {
    const [c, asc] = f.order;
    rows = [...rows].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc === false ? -1 : 1));
  }
  return structuredClone(f.limit ? rows.slice(0, f.limit) : rows);
}
const PKS = { job_members: ["job_id", "user_id"], task_assignments: ["task_id", "user_id"], settings: ["key"] };
function demoInsert(table, rows) {
  const db = demoDb();
  db[table] = db[table] || [];
  const now = new Date().toISOString();
  const out = rows.map((r) => {
    const row = { ...(PKS[table] ? {} : { id: uuid() }), created_at: now, ...r };
    if (table === "tasks") row.status ??= "todo", row.priority ??= 2, row.sort_order ??= Date.now();
    if (table === "jobs") row.status ??= "planned", row.priority ??= 2, row.work_days ??= [1, 2, 3, 4, 5];
    if (table === "job_members") row.status ??= "approved";
    if (table === "time_logs") row.arrived_at ??= now;
    if (table === "photos") row.folder ??= "photos", row.mime ??= "image/jpeg";
    if (table === "estimates") row.status ??= "pending", row.source ??= "manual";
    if (table === "estimate_notes" || table === "estimate_versions") row.created_at ??= now;
    if (table === "events") row.urgency ??= "normal", row.color ??= "orange", row.private ??= false, row.assignees ??= [], row.done ??= false;
    const pk = PKS[table];
    if (pk && db[table].some((x) => pk.every((k) => x[k] === row[k]))) throw new Error("Already added");
    db[table].push(row);
    return row;
  });
  demoSave(db);
  return structuredClone(out);
}
function demoUpdate(table, match, patch) {
  const db = demoDb();
  const out = [];
  (db[table] || []).forEach((r) => {
    if (!matches(r, { eq: match })) return;
    Object.assign(r, patch);
    if (table === "tasks" && "status" in patch) r.completed_at = patch.status === "done" ? new Date().toISOString() : null;
    out.push(r);
  });
  demoSave(db);
  return structuredClone(out);
}
function demoRemove(table, match) {
  const db = demoDb();
  db[table] = (db[table] || []).filter((r) => !matches(r, { eq: match }));
  if (table === "jobs") {
    for (const t of ["tasks", "job_members", "shifts", "time_logs", "notes", "photos"]) db[t] = (db[t] || []).filter((r) => r.job_id !== match.id);
  }
  if (table === "tasks") db.task_assignments = db.task_assignments.filter((a) => a.task_id !== match.id);
  demoSave(db);
}

function demoAddEstimateVersion(id, me, v) {
  const db = demoDb();
  const e = db.estimates.find((x) => x.id === id);
  if (!e) throw new Error("Estimate not found");
  db.estimate_versions = db.estimate_versions || [];
  const next = Math.max(0, ...db.estimate_versions.filter((x) => x.estimate_id === id).map((x) => x.version)) + 1;
  const now = new Date().toISOString();
  db.estimate_versions.push({ id: uuid(), estimate_id: id, version: next, file_path: v.file_path, file_name: v.file_name, amount: v.amount ?? e.amount, note: v.note || null, created_by: me, created_at: now });
  if (v.file_path) { e.file_path = v.file_path; e.file_name = v.file_name; }
  if (v.amount != null) e.amount = v.amount;
  if (e.job_id && v.file_path && db.jobs.some((j) => j.id === e.job_id)) {
    db.photos.push({ id: uuid(), job_id: e.job_id, user_id: me, path: v.file_path, folder: "estimates", file_name: v.file_name || "Estimate.pdf", mime: (v.file_name || "").toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg", caption: `Estimate V${next}`, created_at: now });
  }
  demoSave(db);
  return next;
}

function demoApproveEstimate(id, me) {
  const db = demoDb();
  const e = db.estimates.find((x) => x.id === id);
  if (!e) throw new Error("Estimate not found");
  const curV = Math.max(0, ...(db.estimate_versions || []).filter((x) => x.estimate_id === id).map((x) => x.version)) || null;
  e.approved_version = curV;
  if (e.job_id && db.jobs.some((j) => j.id === e.job_id)) { e.status = "approved"; demoSave(db); return e.job_id; }
  const desc = [e.description, e.number && `Estimate #${e.number}`, e.client_phone && `Client phone: ${e.client_phone}`, e.client_email && `Client email: ${e.client_email}`].filter(Boolean).join("\n");
  const job = { id: uuid(), title: e.title, client: e.client, address: e.address, description: desc || null, start_date: e.proposed_start || new Date().toLocaleDateString("en-CA"),
    end_date: e.proposed_end || null, start_time: "08:00", work_days: [1, 2, 3, 4, 5], status: "planned", priority: 2, created_by: me, created_at: new Date().toISOString() };
  db.jobs.push(job);
  db.job_members.push({ job_id: job.id, user_id: me, status: "approved", added_by: me, created_at: job.created_at });
  if (e.file_path) db.photos.push({ id: uuid(), job_id: job.id, user_id: me, path: e.file_path, folder: "estimates", file_name: e.file_name || "Estimate.pdf", mime: (e.file_name || "").toLowerCase().endsWith(".pdf") ? "application/pdf" : "image/jpeg", caption: `Approved estimate${curV ? ` (V${curV})` : ""}`, created_at: job.created_at });
  Object.assign(e, { status: "approved", job_id: job.id, decided_by: me, decided_at: job.created_at });
  demoSave(db);
  return job.id;
}

export function demoReset() { localStorage.removeItem(DKEY); memoryDb = {}; demoEnsureSeed(); }

function demoEnsureSeed() {
  const existing = demoDb();
  if (existing.profiles?.length) return;
  const d = (offset) => { const x = new Date(); x.setDate(x.getDate() + offset); return x.toLocaleDateString("en-CA"); };
  const ts = (dayOffset, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + dayOffset); x.setHours(h, m, 0, 0); return x.toISOString(); };
  const P = {
    boss: uuid(), boss2: uuid(), mike: uuid(), luis: uuid(), tasha: uuid(), dre: uuid(), new1: uuid(),
  };
  const profiles = [
    { id: P.boss, full_name: "Jordan Mills", email: "jordan@demo.co", phone: "352-555-0101", role: "boss", status: "active" },
    { id: P.boss2, full_name: "Renee Carter", email: "renee@demo.co", phone: "352-555-0102", role: "boss", status: "active" },
    { id: P.mike, full_name: "Mike Alvarez", email: "mike@demo.co", phone: "352-555-0111", role: "employee", status: "active" },
    { id: P.luis, full_name: "Luis Ortega", email: "luis@demo.co", phone: "352-555-0112", role: "employee", status: "active" },
    { id: P.tasha, full_name: "Tasha Greene", email: "tasha@demo.co", phone: "352-555-0113", role: "employee", status: "active" },
    { id: P.dre, full_name: "Andre Wilson", email: "dre@demo.co", phone: "352-555-0114", role: "employee", status: "active" },
    { id: P.new1, full_name: "Casey Brooks", email: "casey@demo.co", phone: "", role: "employee", status: "pending" },
  ].map((p) => ({ ...p, created_at: ts(-30, 9) }));

  const J = { kitchen: uuid(), deck: uuid(), office: uuid(), roof: uuid(), bath: uuid() };
  const jobs = [
    { id: J.kitchen, title: "Smith Kitchen Remodel", client: "Dana Smith", address: "1428 NW 16th Ave, Gainesville, FL 32605", description: "Full gut and remodel. New cabinets, quartz counters, tile backsplash, LVP flooring. Client works from home — keep side door closed (dog).", start_date: d(-6), end_date: d(18), start_time: "08:00", status: "active", priority: 1 },
    { id: J.deck, title: "Lakeview Deck Build", client: "R. Patel", address: "6201 SW 35th Way, Gainesville, FL 32608", description: "16x20 composite deck with stairs and rail. Permit posted on garage window.", start_date: d(-2), end_date: d(9), start_time: "07:30", status: "active", priority: 2 },
    { id: J.office, title: "Main St Office Buildout", client: "Harbor Dental", address: "220 N Main St, Gainesville, FL 32601", description: "Tenant improvement: 4 operatories, framing, drywall, drop ceiling. Coordinate with electrician on Thursdays.", start_date: d(5), end_date: d(40), start_time: "08:00", status: "planned", priority: 2 },
    { id: J.roof, title: "Oak Hollow Roof Repair", client: "M. Johnson", address: "4417 NW 34th St, Gainesville, FL 32605", description: "Storm damage — replace ~6 squares of shingles and two vents. Waiting on insurance adjuster.", start_date: d(2), end_date: d(4), start_time: "07:00", status: "on_hold", priority: 1 },
    { id: J.bath, title: "Hughes Bathroom", client: "T. Hughes", address: "915 SE 4th St, Gainesville, FL 32601", description: "Walk-in shower conversion.", start_date: d(-30), end_date: d(-10), start_time: "08:30", status: "done", priority: 3 },
  ].map((j) => ({ ...j, work_days: [1, 2, 3, 4, 5], created_by: P.boss, created_at: ts(-20, 9) }));

  const job_members = [
    [J.kitchen, P.mike], [J.kitchen, P.luis], [J.kitchen, P.boss], [J.deck, P.tasha], [J.deck, P.dre], [J.office, P.mike], [J.roof, P.luis], [J.bath, P.tasha],
  ].map(([job_id, user_id]) => ({ job_id, user_id, status: "approved", added_by: P.boss, created_at: ts(-7, 9) }));
  job_members.push({ job_id: J.deck, user_id: P.mike, status: "requested", added_by: P.mike, created_at: ts(-1, 17) });

  const T = (job_id, title, priority, status, extra = {}) => ({ id: uuid(), job_id, title, priority, status, description: "", due_date: null, sort_order: Math.random(), completed_at: status === "done" ? ts(-2, 15) : null, created_by: P.boss, created_at: ts(-6, 9), ...extra });
  const tasks = [
    T(J.kitchen, "Demo old cabinets & counters", 1, "done", { start_date: d(-9), due_date: d(-6) }),
    T(J.kitchen, "Haul debris to dump", 2, "done", { start_date: d(-6), due_date: d(-5) }),
    T(J.kitchen, "Run new plumbing for sink island", 1, "in_progress", { start_date: d(-4), due_date: d(1) }),
    T(J.kitchen, "Install base cabinets", 1, "todo", { start_date: d(2), due_date: d(4) }),
    T(J.kitchen, "Install upper cabinets", 2, "todo", { start_date: d(4), due_date: d(6) }),
    T(J.kitchen, "Template for quartz counters", 2, "todo", { start_date: d(7), due_date: d(8) }),
    T(J.kitchen, "Tile backsplash", 3, "todo"),
    T(J.deck, "Set footings & posts", 1, "done"),
    T(J.deck, "Frame joists & beams", 1, "in_progress", { due_date: d(1) }),
    T(J.deck, "Lay composite decking", 2, "todo"),
    T(J.deck, "Build stairs", 2, "todo"),
    T(J.deck, "Install railing", 3, "todo"),
    T(J.office, "Layout & chalk walls", 1, "todo"),
    T(J.office, "Frame operatories", 1, "todo"),
    T(J.roof, "Tear off damaged shingles", 1, "todo"),
    T(J.bath, "Waterproof shower pan", 1, "done"),
    T(J.bath, "Tile shower walls", 1, "done"),
  ];
  const find = (t) => tasks.find((x) => x.title.startsWith(t)).id;
  const task_assignments = [
    [find("Demo old"), P.mike], [find("Demo old"), P.luis], [find("Haul"), P.luis], [find("Run new"), P.mike],
    [find("Install base"), P.mike], [find("Install base"), P.luis], [find("Set footings"), P.dre], [find("Frame joists"), P.tasha],
    [find("Frame joists"), P.dre], [find("Lay composite"), P.tasha], [find("Waterproof"), P.tasha], [find("Tile shower"), P.tasha],
  ].map(([task_id, user_id]) => ({ task_id, user_id, created_at: ts(-6, 9) }));

  const shifts = [];
  for (let i = -1; i < 6; i++) {
    const dt = new Date(); dt.setDate(dt.getDate() + i);
    if ([0, 6].includes(dt.getDay())) continue;
    shifts.push({ id: uuid(), job_id: J.kitchen, user_id: P.mike, work_date: d(i), start_time: "08:00", end_time: "16:30" });
    shifts.push({ id: uuid(), job_id: J.kitchen, user_id: P.luis, work_date: d(i), start_time: "08:00", end_time: "16:30" });
    shifts.push({ id: uuid(), job_id: J.deck, user_id: P.tasha, work_date: d(i), start_time: "07:30", end_time: "15:30" });
    shifts.push({ id: uuid(), job_id: J.deck, user_id: P.dre, work_date: d(i), start_time: "07:30", end_time: "15:30" });
  }

  const time_logs = [
    { id: uuid(), job_id: J.kitchen, user_id: P.mike, arrived_at: ts(-1, 7, 52), departed_at: ts(-1, 16, 35) },
    { id: uuid(), job_id: J.kitchen, user_id: P.luis, arrived_at: ts(-1, 8, 4), departed_at: ts(-1, 16, 30) },
    { id: uuid(), job_id: J.deck, user_id: P.tasha, arrived_at: ts(-1, 7, 25), departed_at: ts(-1, 15, 40) },
    { id: uuid(), job_id: J.kitchen, user_id: P.mike, arrived_at: ts(0, 7, 55), departed_at: null },
    { id: uuid(), job_id: J.deck, user_id: P.dre, arrived_at: ts(0, 7, 28), departed_at: null },
  ].map((t) => ({ ...t, created_at: t.arrived_at }));

  const notes = [
    { id: uuid(), job_id: J.kitchen, user_id: P.mike, body: "Found old galvanized supply line behind the sink wall — recommend replacing while the wall is open.", created_at: ts(-1, 10, 15) },
    { id: uuid(), job_id: J.kitchen, user_id: P.boss, body: "Approved by client. Add 2 hrs to plumbing task.", created_at: ts(-1, 13, 2) },
    { id: uuid(), job_id: J.deck, user_id: P.tasha, body: "Lumber delivery short 4 joists. Supplier bringing them tomorrow AM.", created_at: ts(-1, 11, 40) },
  ];

  const notifications = [
    { id: uuid(), title: "Head to Smith Kitchen Remodel", body: "Starts at 8:00 AM · 1428 NW 16th Ave, Gainesville, FL 32605", job_id: J.kitchen, kind: "reminder", recipients: [P.mike, P.luis, P.boss], created_at: ts(0, 7, 30) },
    { id: uuid(), title: "Rain tomorrow", body: "Deck crew: bring tarps for the lumber pile.", job_id: J.deck, kind: "message", recipients: [P.tasha, P.dre, P.boss], created_by: P.boss, created_at: ts(-1, 16, 0) },
  ];

  demoSave({
    profiles, invites: [], settings: [
      { key: "reminder_minutes", value: "30" }, { key: "timezone", value: "America/New_York" }, { key: "join_requires_approval", value: "false" },
    ],
    jobs, job_members, tasks, task_assignments, shifts, time_logs, notes, photos: [], push_subscriptions: [], notifications,
    estimates: [
      { id: uuid(), number: "1051", title: "Patel Kitchen Refresh", client: "A. Patel", client_phone: "352-555-0144", client_email: "", address: "3302 NW 23rd Ave, Gainesville, FL 32605", description: "Paint cabinets, new hardware, LVP flooring in kitchen and dining.", amount: 14800, proposed_start: d(9), proposed_end: d(20), status: "pending", source: "manual", created_by: P.boss, created_at: ts(-1, 15) },
      { id: uuid(), number: "1049", title: "Greene Bathroom Remodel", client: "L. Greene", client_phone: "", client_email: "", address: "811 SW 8th Ave, Gainesville, FL 32601", description: "Tub-to-shower conversion with tile surround.", amount: 11250, proposed_start: d(14), proposed_end: d(25), status: "on_hold", source: "manual", created_by: P.boss2, created_at: ts(-4, 10) },
      { id: uuid(), number: "1047", title: "Lakeview Deck Build", client: "R. Patel", address: "6201 SW 35th Way, Gainesville, FL 32608", description: "16x20 composite deck.", amount: 18450, proposed_start: d(-2), proposed_end: d(9), status: "approved", job_id: J.deck, source: "manual", created_by: P.boss, decided_by: P.boss, decided_at: ts(-6, 11), created_at: ts(-9, 10) },
      { id: uuid(), number: "1044", title: "Fence Replacement", client: "K. Moore", address: "1200 NE 9th St, Gainesville, FL 32601", description: "120 ft privacy fence.", amount: 6900, status: "declined", source: "manual", created_by: P.boss, decided_by: P.boss2, decided_at: ts(-3, 9), created_at: ts(-12, 10) },
    ],
    estimate_versions: [],
    estimate_notes: [],
    messages: [
      { id: uuid(), user_id: P.boss, body: "Morning all — inspector at Smith Kitchen around 11. Keep the side door shut, dog's loose.", created_at: ts(0, 6, 52) },
      { id: uuid(), user_id: P.mike, body: "Copy. Plumbing on the island will be roughed in before he gets there.", created_at: ts(0, 7, 4) },
      { id: uuid(), user_id: P.tasha, body: "Deck crew is short 4 joists, supplier dropping them at 10.", created_at: ts(0, 7, 31) },
    ],
    events: [
      { id: uuid(), title: "Call electrical contractor", notes: "Confirm rough-in date for Harbor Dental. Ask about panel upgrade quote.", event_date: d(0), start_time: "10:00", end_time: null, color: "blue", urgency: "high", job_id: J.office, private: false, assignees: [], done: false, created_by: P.boss, created_at: ts(-1, 9) },
      { id: uuid(), title: "Insurance adjuster on site", notes: "Meet at Oak Hollow. Bring photos of storm damage.", event_date: d(1), start_time: "13:30", end_time: "14:30", color: "orange", urgency: "urgent", job_id: J.roof, private: false, assignees: [P.luis], done: false, created_by: P.boss, created_at: ts(-1, 9) },
      { id: uuid(), title: "Order quartz samples", notes: "", event_date: d(0), start_time: null, end_time: null, color: "purple", urgency: "normal", job_id: J.kitchen, private: true, assignees: [], done: false, created_by: P.boss, created_at: ts(-1, 9) },
    ],
    _session: null,
  });
  // Demo version history + notes for the sample estimates
  const db = demoDb();
  const [patel, greene, lake] = db.estimates;
  db.estimate_versions = [
    { id: uuid(), estimate_id: patel.id, version: 1, file_path: null, file_name: null, amount: 13200, note: "Original", created_by: P.boss, created_at: ts(-6, 10) },
    { id: uuid(), estimate_id: patel.id, version: 2, file_path: null, file_name: null, amount: 14800, note: "Added dining room flooring", created_by: P.boss2, created_at: ts(-1, 15) },
    { id: uuid(), estimate_id: greene.id, version: 1, file_path: null, file_name: null, amount: 11250, note: "Original", created_by: P.boss2, created_at: ts(-4, 10) },
    { id: uuid(), estimate_id: lake.id, version: 1, file_path: null, file_name: null, amount: 18450, note: "Original", created_by: P.boss, created_at: ts(-9, 10) },
  ];
  lake.approved_version = 1;
  // Demo line items on the approved deck estimate (shows in the deck job's ETI tab)
  db.estimate_items = [
    ["Footings & posts", "Dig and pour 9 footings, set 6x6 posts", 9, 145],
    ["Framing: joists & beams", "Pressure-treated 2x10 joists 16\" o.c., doubled beam", 320, 6.5],
    ["Composite decking", "Trex Enhance, Toasted Sand, hidden fasteners", 320, 18.75],
    ["Stairs", "4-step stair with composite treads", 1, 1350],
    ["Railing", "Aluminum rail with balusters", 48, 38],
    ["Permit & inspections", "", 1, 615],
  ].map(([name, description, qty, rate], i) => ({ id: uuid(), estimate_id: lake.id, sort_order: i + 1, name, description, qty, rate,
    amount: Math.round(qty * rate * 100) / 100, source: "quickbooks", created_by: P.boss, created_at: ts(-9, 10) }));
  // Shaped like a real QuickBooks PDF import: row numbers as names, the work in the description
  db.estimate_items.push(...[
    ["1.", "Service Demo: Remove all flooring and baseboards throughout (excluding bathrooms): Vinyl = 1709 sf Carpet = 593 sf", 1, 4579.75],
    ["2.", "Service Family Room Demo: -remove roller shades from family room 4 windows -remove cabinetry on either side of fireplace", 1, 2845],
    ["3.", "materials 40 bags of self leveler buckets screed", 1, 1575],
  ].map(([name, description, qty, rate], i) => ({ id: uuid(), estimate_id: patel.id, sort_order: i + 1, name, description, qty, rate,
    amount: rate, source: "quickbooks", created_by: P.boss, created_at: ts(-1, 15) })));
  db.estimate_payments = [];
  db.estimate_notes = [
    { id: uuid(), estimate_id: patel.id, user_id: P.boss2, body: "Client asked to price LVP in the dining room too — updated in V2.", created_at: ts(-1, 15, 5) },
    { id: uuid(), estimate_id: patel.id, user_id: P.boss, body: "Follow up Thursday if no answer.", created_at: ts(-1, 16, 40) },
    { id: uuid(), estimate_id: greene.id, user_id: P.boss2, body: "On hold until client's insurance check clears.", created_at: ts(-3, 9) },
  ];
  demoSave(db);
}
