// Estimate line items + payments (bosses only).
// - Line items: add/edit by hand, or import from QuickBooks by pasting the estimate's table,
//   uploading a spreadsheet (CSV/Excel), or reading the estimate PDF. Everything lands in an
//   editable preview first.
// - Payments: record a payment against specific line items (or as a deposit). A line item that's
//   paid in full is locked: it can't be selected for payment again or have its price changed.
import * as api from "./api.js";
import { itemLabel } from "./items.js";
import {
  html, useState, useEffect, useRef, useMemo,
  useStore, act, toast, person, firstName, fmtDate, today, I, Sheet, Field, Confirm,
} from "./lib.js";

const money = (n) => (n == null || n === "" || isNaN(n) ? "" : Number(n).toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const num = (v) => {
  if (v == null) return NaN;
  let s = String(v).trim();
  if (!s) return NaN;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/[()$,\s]/g, "").replace(/^-/, "");
  if (!/^\d*\.?\d+$/.test(s)) return NaN;
  return (neg ? -1 : 1) * Number(s);
};
const METHODS = ["Check", "Cash", "Card", "Bank transfer", "Other"];
const needsUpdate = (e) => /estimate_items|estimate_payments|relation .* does not exist|schema cache/i.test(e?.message || "");
const SETUP_MSG = "Line items need database update 09. Ask a boss to run it in Supabase.";

// ================================================================ panel on the estimate
export function MoneyPanel({ est, onChanged }) {
  const s = useStore();
  const [items, setItems] = useState(null);
  const [pays, setPays] = useState([]);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [sheet, setSheet] = useState(null); // {kind:"item", item} | {kind:"import"} | {kind:"pay"}
  const [delPay, setDelPay] = useState(null);

  async function load() {
    try {
      const [it, py] = await Promise.all([
        api.list("estimate_items", { eq: { estimate_id: est.id }, order: ["sort_order"] }),
        api.list("estimate_payments", { eq: { estimate_id: est.id }, order: ["paid_on", false] }),
      ]);
      setItems(it); setPays(py); setSetupNeeded(false);
    } catch (e) {
      if (needsUpdate(e)) { setSetupNeeded(true); setItems([]); } else { toast(e.message || "Couldn't load line items", "error"); setItems([]); }
    }
  }
  useEffect(() => { load(); }, [est.id]);

  const paidByItem = useMemo(() => {
    const m = {};
    for (const p of pays) for (const a of p.allocations || []) m[a.item_id] = r2((m[a.item_id] || 0) + Number(a.amount));
    return m;
  }, [pays]);
  const itemsTotal = r2((items || []).reduce((a, i) => a + Number(i.amount || 0), 0));
  const total = items?.length ? itemsTotal : Number(est.amount || 0);
  const paid = r2(pays.reduce((a, p) => a + Number(p.amount || 0), 0));
  const balance = r2(total - paid);
  const pct = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 0;
  const isPaid = (i) => (paidByItem[i.id] || 0) >= Number(i.amount || 0) - 0.005 && Number(i.amount) > 0;

  // Keep the estimate's amount equal to its line items' total.
  async function syncAmount(list) {
    const t = r2(list.reduce((a, i) => a + Number(i.amount || 0), 0));
    if (list.length && t !== r2(est.amount)) { try { await api.update("estimates", { id: est.id }, { amount: t }); } catch (_) { /* shown on next load */ } }
  }
  async function reloadAll() { await load(); const it = await api.list("estimate_items", { eq: { estimate_id: est.id } }).catch(() => null); if (it) await syncAmount(it); onChanged && onChanged(); }

  if (items === null) return html`<div class="money-panel"><div class="loading" style="min-height:80px"><div class="spinner"></div></div></div>`;

  return html`<section class="money-panel">
    <div class="row spread"><span class="field-label" style="margin:0">Line items${items.length ? ` · ${items.length}` : ""}</span>
      ${items.length > 0 && html`<strong>${money(itemsTotal)}</strong>`}</div>

    ${setupNeeded ? html`<p class="small muted">${SETUP_MSG}</p>` : html`
    ${items.length > 0 && html`<div class="li-list">${items.map((i) => {
      const pd = paidByItem[i.id] || 0; const full = isPaid(i);
      return html`<button key=${i.id} class="li-row ${full ? "paid" : ""}" onClick=${() => setSheet({ kind: "item", item: i })}>
        <span class="li-main"><strong>${itemLabel(i).title}</strong>${itemLabel(i).detail && itemLabel(i).detail !== itemLabel(i).title && html`<span class="li-desc">${itemLabel(i).detail}</span>`}
          <span class="li-math">${Number(i.qty)} × ${money(i.rate)}</span></span>
        <span class="li-amt">${money(i.amount)}
          ${full ? html`<span class="li-badge paid">${I.check} Paid</span>` : pd > 0 ? html`<span class="li-badge part">${money(pd)} paid</span>` : null}</span>
      </button>`;
    })}</div>`}
    <div class="li-actions">
      <button class="btn soft" onClick=${() => setSheet({ kind: "import" })}>${I.plus} Import from QuickBooks</button>
      <button class="btn ghost" onClick=${() => setSheet({ kind: "item", item: null })}>${I.plus} Add line item</button>
    </div>

    <div class="pay-summary">
      <div class="pay-nums">
        <div><span class="small muted">Total</span><strong>${money(total) || "$0.00"}</strong></div>
        <div><span class="small muted">Paid</span><strong class="ok">${money(paid)}</strong></div>
        <div><span class="small muted">Balance</span><strong class=${balance > 0 ? "due" : "ok"}>${money(balance)}</strong></div>
      </div>
      <div class="pay-bar"><i style=${`width:${pct}%`}></i></div>
      <button class="btn block" disabled=${total <= 0 || balance <= 0} onClick=${() => setSheet({ kind: "pay" })}>${balance <= 0 && total > 0 ? "Paid in full" : html`${I.plus} Record a payment`}</button>
    </div>

    ${pays.length > 0 && html`<div class="pay-list">
      <span class="field-label">Payments · ${pays.length}</span>
      ${pays.map((p) => html`<div class="li" key=${p.id}>
        <span class="grow" style="min-width:0"><strong>${money(p.amount)} · ${p.method || "Payment"}${p.reference ? " #" + p.reference : ""}</strong>
          <span class="small">${fmtDate(p.paid_on)}${p.recorded_by ? " · " + firstName(person(p.recorded_by)) : ""} ·
            ${(p.allocations || []).length ? (p.allocations || []).map((a) => (items.find((i) => i.id === a.item_id) ? itemLabel(items.find((i) => i.id === a.item_id)).title : "item")).join(", ") : "Deposit / general"}</span>
          ${p.note && html`<span class="small">${p.note}</span>`}</span>
        <button class="icon-btn" aria-label="Delete payment" onClick=${() => setDelPay(p)}>${I.trash}</button>
      </div>`)}</div>`}
    `}

    ${sheet?.kind === "item" && html`<${ItemSheet} est=${est} item=${sheet.item} count=${items.length} paidAmt=${sheet.item ? paidByItem[sheet.item.id] || 0 : 0}
      onClose=${() => setSheet(null)} onSaved=${reloadAll} />`}
    ${sheet?.kind === "import" && html`<${ImportSheet} est=${est} existing=${items} anyPaid=${pays.length > 0} onClose=${() => setSheet(null)} onSaved=${reloadAll} />`}
    ${sheet?.kind === "pay" && html`<${PaySheet} est=${est} items=${items} paidByItem=${paidByItem} balance=${balance} onClose=${() => setSheet(null)} onSaved=${reloadAll} />`}
    ${delPay && html`<${Confirm} title="Delete this payment?" text=${`${money(delPay.amount)} on ${fmtDate(delPay.paid_on)} will be removed and its line items will show as unpaid again.`}
      onClose=${() => setDelPay(null)} onOk=${async () => { if (await act(() => api.remove("estimate_payments", { id: delPay.id }), "Payment deleted")) { setDelPay(null); reloadAll(); } }} />`}
  </section>`;
}

// ================================================================ add / edit one line item
function ItemSheet({ est, item, count, paidAmt, onClose, onSaved }) {
  const s = useStore();
  const locked = item && paidAmt > 0;
  const [f, setF] = useState({ name: item?.name || "", description: item?.description || "", qty: item ? String(Number(item.qty)) : "1", rate: item ? String(Number(item.rate)) : "" });
  const [del, setDel] = useState(false);
  const qty = num(f.qty), rate = num(f.rate);
  const amount = isNaN(qty) || isNaN(rate) ? NaN : r2(qty * rate);
  async function save() {
    if (!f.name.trim()) return toast("Name the line item", "error");
    if (isNaN(amount)) return toast("Enter a quantity and a rate", "error");
    const row = { name: f.name.trim(), description: f.description.trim() || null, qty, rate: r2(rate), amount };
    const ok = await act(() => (item ? api.update("estimate_items", { id: item.id }, locked ? { name: row.name, description: row.description } : row)
      : api.insert("estimate_items", { ...row, estimate_id: est.id, sort_order: Date.now(), source: "manual", created_by: s.me.id })), item ? "Saved" : "Line item added");
    if (ok) { onSaved(); onClose(); }
  }
  return html`<${Sheet} title=${item ? "Line item" : "Add line item"} onClose=${onClose}
    footer=${html`${item && !locked && html`<button class="icon-btn" aria-label="Delete line item" onClick=${() => setDel(true)}>${I.trash}</button>`}
      <button class="btn ghost" onClick=${onClose}>Cancel</button><button class="btn" onClick=${save}>${item ? "Save" : "Add"}</button>`}>
    <${Field} label="Product / service"><input type="text" value=${f.name} onInput=${(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Framing" /></${Field}>
    <${Field} label="Description (optional)"><textarea rows="2" value=${f.description} onInput=${(e) => setF({ ...f, description: e.target.value })}></textarea></${Field}>
    <div class="three">
      <${Field} label="Qty"><input type="text" inputmode="decimal" disabled=${locked} value=${f.qty} onInput=${(e) => setF({ ...f, qty: e.target.value })} /></${Field}>
      <${Field} label="Rate"><input type="text" inputmode="decimal" disabled=${locked} value=${f.rate} onInput=${(e) => setF({ ...f, rate: e.target.value })} placeholder="$0.00" /></${Field}>
      <${Field} label="Amount"><input type="text" disabled value=${isNaN(amount) ? "" : money(amount)} /></${Field}>
    </div>
    ${locked && html`<p class="small muted">${money(paidAmt)} has been paid on this item, so its price is locked. Delete that payment first to change it.</p>`}
    ${del && html`<${Confirm} title="Delete this line item?" text=${`“${itemLabel(item).title}” will be removed from the estimate.`} onClose=${() => setDel(false)}
      onOk=${async () => { if (await act(() => api.remove("estimate_items", { id: item.id }), "Line item deleted")) { onSaved(); onClose(); } }} />`}
  </${Sheet}>`;
}

// ================================================================ record a payment
function PaySheet({ est, items, paidByItem, balance, onClose, onSaved }) {
  const s = useStore();
  const left = (i) => r2(Number(i.amount || 0) - (paidByItem[i.id] || 0));
  const open = items.filter((i) => left(i) > 0.004);
  const [sel, setSel] = useState([]);
  const [amount, setAmount] = useState("");
  const [touched, setTouched] = useState(false);
  const [method, setMethod] = useState("Check");
  const [paidOn, setPaidOn] = useState(today());
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const selOwed = r2(open.filter((i) => sel.includes(i.id)).reduce((a, i) => a + left(i), 0));
  const toggle = (id) => {
    const next = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id];
    setSel(next);
    if (!touched) setAmount(next.length ? String(r2(open.filter((i) => next.includes(i.id)).reduce((a, i) => a + left(i), 0))) : "");
  };
  const amt = num(amount);

  async function save() {
    if (isNaN(amt) || amt <= 0) return toast("Enter the amount paid", "error");
    if (amt > balance + 0.004) return toast(`That's more than the balance (${money(balance)}).`, "error");
    if (sel.length && amt > selOwed + 0.004) return toast(`The selected items only owe ${money(selOwed)}. Select more items, or untick them to record a deposit.`, "error");
    // Pay the selected items in order; the last one can be paid in part.
    let rest = r2(amt);
    const allocations = [];
    for (const i of open.filter((x) => sel.includes(x.id))) {
      if (rest <= 0) break;
      const a = r2(Math.min(rest, left(i)));
      allocations.push({ item_id: i.id, amount: a });
      rest = r2(rest - a);
    }
    const ok = await act(() => api.insert("estimate_payments", {
      estimate_id: est.id, amount: r2(amt), method, paid_on: paidOn, reference: reference.trim() || null, note: note.trim() || null, allocations, recorded_by: s.me.id,
    }), "Payment recorded");
    if (ok) { onSaved(); onClose(); }
  }

  return html`<${Sheet} title="Record a payment" onClose=${onClose}
    footer=${html`<button class="btn ghost" onClick=${onClose}>Cancel</button><button class="btn" onClick=${save}>Save payment</button>`}>
    ${items.length > 0 && html`<${Field} label="What is this payment for?">
      <div class="pay-items">${items.map((i) => {
        const l = left(i); const full = l <= 0.004;
        return html`<label key=${i.id} class="pay-item ${full ? "paid" : ""} ${sel.includes(i.id) ? "on" : ""}">
          <input type="checkbox" disabled=${full} checked=${sel.includes(i.id)} onChange=${() => toggle(i.id)} />
          <span class="grow"><strong>${itemLabel(i).title}</strong><span class="small">${full ? "Paid in full" : l < Number(i.amount) ? `${money(l)} left of ${money(i.amount)}` : money(i.amount)}</span></span>
          ${full && html`<span class="li-badge paid">${I.check} Paid</span>`}
        </label>`;
      })}</div>
      <span class="hint">${sel.length ? `${sel.length} selected · ${money(selOwed)} owed` : "Leave all unticked to record a deposit or general payment."}</span>
    </${Field}>`}
    <div class="two">
      <${Field} label="Amount paid"><input type="text" inputmode="decimal" value=${amount} placeholder=${money(balance)} onInput=${(e) => { setTouched(true); setAmount(e.target.value); }} /></${Field}>
      <${Field} label="Date paid"><input type="date" value=${paidOn} onInput=${(e) => setPaidOn(e.target.value)} /></${Field}>
    </div>
    <${Field} label="How it was paid"><div class="seg wrap">${METHODS.map((m) => html`<button type="button" key=${m} class=${method === m ? "on" : ""} onClick=${() => setMethod(m)}>${m}</button>`)}</div></${Field}>
    <div class="two">
      <${Field} label="Check # / reference (optional)"><input type="text" value=${reference} onInput=${(e) => setReference(e.target.value)} /></${Field}>
      <${Field} label="Note (optional)"><input type="text" value=${note} onInput=${(e) => setNote(e.target.value)} /></${Field}>
    </div>
    <p class="small muted">Balance before this payment: ${money(balance)}</p>
  </${Sheet}>`;
}

// ================================================================ import from QuickBooks
// File readers are hosted inside the app (vendor/) — no outside code is loaded.
const MAX_IMPORT_MB = 10;

function ImportSheet({ est, existing, anyPaid, onClose, onSaved }) {
  const s = useStore();
  const [mode, setMode] = useState("paste");
  const [text, setText] = useState("");
  const [rows, setRows] = useState(null);
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileIn = useRef();
  const pdfIn = useRef();

  function preview(parsed, from) {
    if (!parsed.length) return toast(`No line items found in that ${from}. Check it has columns like Product/Service, Qty, Rate and Amount.`, "error");
    setRows(parsed.map((r) => ({ ...r, qty: String(r.qty), rate: String(r.rate) })));
  }
  async function fromFile(e) {
    const file = e.target.files[0]; e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > MAX_IMPORT_MB * 1024 * 1024) throw new Error(`That file is over ${MAX_IMPORT_MB} MB.`);
      let table;
      if (/\.csv$|text\/csv/i.test(file.name + " " + file.type)) table = parseCSV(await file.text());
      else if (/\.xls$/i.test(file.name)) throw new Error("Old .xls files can't be read. In Excel, save it as .xlsx or CSV and try again.");
      else table = await readXlsx(await file.arrayBuffer());
      preview(parseTable(table), "file");
    } catch (err) { toast(err.message || "Couldn't read that file", "error"); }
    setBusy(false);
  }
  async function fromPdf(src) {
    if (src instanceof Blob && src.size > 25 * 1024 * 1024) return toast("That PDF is over 25 MB.", "error");
    setBusy(true);
    try { preview(parseTable(await pdfToRows(src), { pdf: true }), "PDF"); }
    catch (err) { toast(err.message || "Couldn't read that PDF", "error"); }
    setBusy(false);
  }
  async function estimatePdf() {
    if (!est.file_path) return toast("This estimate has no PDF yet. Upload one, or pick a PDF from your phone.", "error");
    const urls = await api.photoUrls([est.file_path]);
    fromPdf(urls[est.file_path] || est.file_path);
  }

  const set = (idx, k, v) => setRows(rows.map((r, i) => (i === idx ? { ...r, [k]: v } : r)));
  const clean = (rows || []).map((r) => ({ ...r, q: num(r.qty), rt: num(r.rate) })).filter((r) => r.name.trim() || r.description.trim());
  const bad = clean.filter((r) => isNaN(r.q) || isNaN(r.rt));
  const total = r2(clean.reduce((a, r) => a + (isNaN(r.q) || isNaN(r.rt) ? 0 : r.q * r.rt), 0));

  async function save() {
    if (!clean.length) return toast("Nothing to import", "error");
    if (bad.length) return toast(`Fix the quantity or rate on ${bad.length} ${bad.length === 1 ? "row" : "rows"} first`, "error");
    setBusy(true);
    const base = Date.now();
    const ok = await act(async () => {
      if (replace && existing.length) for (const i of existing) await api.remove("estimate_items", { id: i.id });
      await api.insert("estimate_items", clean.map((r, i) => ({
        estimate_id: est.id, name: (r.name || r.description).trim().slice(0, 200), description: r.name.trim() ? r.description.trim() || null : null,
        qty: r.q, rate: r2(r.rt), amount: r2(r.q * r.rt), sort_order: base + i, source: "quickbooks", created_by: s.me.id,
      })));
    }, `${clean.length} line ${clean.length === 1 ? "item" : "items"} imported`);
    setBusy(false);
    if (ok) { onSaved(); onClose(); }
  }

  if (rows) return html`<${Sheet} title=${`Check ${clean.length} line ${clean.length === 1 ? "item" : "items"}`} onClose=${onClose}
    footer=${html`<button class="btn ghost" onClick=${() => setRows(null)}>Back</button><button class="btn" disabled=${busy} onClick=${save}>Import ${clean.length} · ${money(total)}</button>`}>
    <p class="small muted" style="margin-top:0">Fix anything that came across wrong. Tap a cell to edit it.</p>
    <div class="imp-table">
      <div class="imp-head"><span>Product / service</span><span>Description</span><span>Qty</span><span>Rate</span><span>Amount</span><span></span></div>
      ${rows.map((r, i) => {
        const q = num(r.qty), rt = num(r.rate); const badRow = isNaN(q) || isNaN(rt);
        return html`<div class="imp-row ${badRow ? "bad" : ""}" key=${i}>
          <input aria-label="Product or service" value=${r.name} onInput=${(e) => set(i, "name", e.target.value)} />
          <input aria-label="Description" value=${r.description} onInput=${(e) => set(i, "description", e.target.value)} />
          <input aria-label="Quantity" inputmode="decimal" value=${r.qty} onInput=${(e) => set(i, "qty", e.target.value)} />
          <input aria-label="Rate" inputmode="decimal" value=${r.rate} onInput=${(e) => set(i, "rate", e.target.value)} />
          <span class="imp-amt">${badRow ? "?" : money(q * rt)}</span>
          <button class="icon-btn" aria-label="Remove row" onClick=${() => setRows(rows.filter((_, j) => j !== i))}>${I.x}</button>
        </div>`;
      })}
    </div>
    <button class="btn ghost sm" style="margin-top:8px" onClick=${() => setRows([...rows, { name: "", description: "", qty: "1", rate: "" }])}>${I.plus} Add a row</button>
    ${existing.length > 0 && html`<label class="check-line"><input type="checkbox" checked=${replace} disabled=${anyPaid} onChange=${(e) => setReplace(e.target.checked)} />
      <span>${anyPaid ? "Adding to the existing line items (payments are recorded, so they can't be replaced)" : `Replace the ${existing.length} existing line ${existing.length === 1 ? "item" : "items"}`}</span></label>`}
  </${Sheet}>`;

  return html`<${Sheet} title="Import from QuickBooks" onClose=${onClose}>
    <div class="seg" style="margin-bottom:14px">
      <button class=${mode === "paste" ? "on" : ""} onClick=${() => setMode("paste")}>Copy & paste</button>
      <button class=${mode === "file" ? "on" : ""} onClick=${() => setMode("file")}>Spreadsheet</button>
      <button class=${mode === "pdf" ? "on" : ""} onClick=${() => setMode("pdf")}>PDF</button>
    </div>
    ${mode === "paste" && html`<ol class="steps small">
        <li>In QuickBooks, open the estimate.</li>
        <li>Drag to select the line items, from the first product/service down to the last amount.</li>
        <li>Copy (Ctrl+C on a computer, Copy on a phone), then paste below.</li>
      </ol>
      <textarea rows="7" placeholder=${"Paste the line items here\n\ne.g.\nFraming\tWalls and headers\t1\t4,500.00\t4,500.00"} value=${text} onInput=${(e) => setText(e.target.value)}></textarea>
      <button class="btn block" style="margin-top:12px" disabled=${!text.trim()} onClick=${() => preview(parseTable(text.split(/\r?\n/).map((l) => (l.includes("\t") ? l.split("\t") : l.split(/\s{2,}/)))), "text")}>Read line items</button>`}
    ${mode === "file" && html`<p class="small">Upload a CSV or Excel file with columns like <b>Product/Service</b>, <b>Description</b>, <b>Qty</b>, <b>Rate</b> and <b>Amount</b>. QuickBooks reports exported to Excel work too.</p>
      <input ref=${fileIn} type="file" class="hidden" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange=${fromFile} />
      <button class="btn block" disabled=${busy} onClick=${() => fileIn.current.click()}>${busy ? "Reading…" : html`${I.plus} Choose a spreadsheet`}</button>`}
    ${mode === "pdf" && html`<p class="small">Reads the line items from a QuickBooks estimate PDF. Always check the preview: PDFs don't always read perfectly.</p>
      <input ref=${pdfIn} type="file" class="hidden" accept="application/pdf" onChange=${(e) => { const f = e.target.files[0]; e.target.value = ""; if (f) fromPdf(f); }} />
      ${est.file_path && html`<button class="btn block" disabled=${busy} onClick=${estimatePdf}>${busy ? "Reading…" : `Read this estimate's PDF${est.file_name ? ` (${est.file_name})` : ""}`}</button>`}
      <button class="btn block ${est.file_path ? "ghost" : ""}" style="margin-top:8px" disabled=${busy} onClick=${() => pdfIn.current.click()}>${I.plus} Choose a PDF</button>`}
  </${Sheet}>`;
}

// ---------------------------------------------------------------- parsing (exported for tests)
export function parseCSV(text) {
  const rows = []; let row = []; let cell = ""; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const HEAD = {
  name: /^(product\s*\/?\s*service|product|service|item|activity|name)$/i,
  description: /^(description|desc|memo|details?)$/i,
  qty: /^(qty|quantity|units?|hours?)$/i,
  rate: /^(rate|price|unit\s*price|sales\s*price|cost)$/i,
  amount: /^(amount|total|line\s*total|ext(ended)?\.?\s*(amount|price)?)$/i,
};
const STOP = /^(sub\s*total|total|tax|sales tax|balance due|deposit|discount|estimate total|thank you|accepted (by|date)|signature)\b/i;
const SKIPLINE = /^(estimate|bill to|ship to|address|date|expiration|estimate\s*#|p\.?o\.?|terms|page \d)/i;

// Turns a grid of cells (from paste, CSV, Excel or PDF) into line items.
export function parseTable(grid, { pdf = false } = {}) {
  const rows = grid.map((r) => r.map((c) => String(c ?? "").replace(/\u00a0/g, " ").trim())).filter((r) => r.some((c) => c));
  // 1. Header row with named columns?
  let map = null, start = 0;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const m = {};
    rows[i].forEach((c, j) => { for (const [k, re] of Object.entries(HEAD)) if (m[k] == null && re.test(c.replace(/[:#*]/g, "").trim())) m[k] = j; });
    if ((m.amount != null || m.rate != null) && (m.name != null || m.description != null || pdf)) { map = m; start = i + 1; break; }
  }
  // In a PDF the columns don't line up cell-for-cell (empty cells vanish), so use the heading
  // only to find where the items start, then read each line by its numbers.
  if (pdf) map = null;
  const out = [];
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    const first = r.find((c) => c) || "";
    if (STOP.test(first) || (map && STOP.test(r[map.name ?? map.description] || ""))) { if (out.length) break; else continue; }
    let item = null;
    if (map) {
      const g = (k) => (map[k] != null ? r[map[k]] || "" : "");
      let qty = num(g("qty")), rate = num(g("rate")), amount = num(g("amount"));
      if (isNaN(qty)) qty = !isNaN(rate) && !isNaN(amount) && rate ? r2(amount / rate) : 1;
      if (isNaN(rate)) rate = !isNaN(amount) ? r2(amount / (qty || 1)) : NaN;
      if (!isNaN(rate) && (g("name") || g("description"))) item = { name: g("name"), description: g("description"), qty, rate };
      else if (out.length && (g("name") || g("description")) && isNaN(amount)) { // wrapped description line
        const prev = out[out.length - 1]; prev.description = [prev.description, g("description") || g("name")].filter(Boolean).join(" "); continue;
      }
    } else {
      // 2. No header: numbers at the end are qty / rate / amount, text before is name + description.
      const cells = r.filter((c) => c);
      const nums = [];
      while (cells.length && !isNaN(num(cells[cells.length - 1])) && nums.length < 4) nums.unshift(num(cells.pop()));
      if (cells.length && /^\d{1,3}[.)]?$/.test(cells[0]) && cells.length > 1) cells.shift(); // row number ("2" or "2.")
      if (cells.length && /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(cells[0])) cells.shift(); // service date
      if (nums.length >= 2 && cells.length) {
        const amount = nums[nums.length - 1];
        const rate = nums.length >= 3 ? nums[nums.length - 2] : nums.length === 2 ? nums[0] : amount;
        let qty = nums.length >= 3 ? nums[nums.length - 3] : 1;
        if (Math.abs(qty * rate - amount) > 0.05 && rate) qty = r2(amount / rate);
        if (SKIPLINE.test(cells[0])) continue;
        item = { name: cells[0], description: cells.slice(1).join(" "), qty, rate };
      } else if (nums.length === 1 && cells.length && !SKIPLINE.test(cells[0])) {
        item = { name: cells[0], description: cells.slice(1).join(" "), qty: 1, rate: nums[0] };
      } else if (!nums.length && cells.length && out.length && !SKIPLINE.test(cells[0]) && (pdf || cells.length === 1)) {
        const prev = out[out.length - 1]; prev.description = [prev.description, cells.join(" ")].filter(Boolean).join(" ");
        continue;
      }
    }
    if (item) out.push({ name: item.name || "", description: item.description || "", qty: item.qty, rate: item.rate });
  }
  return out;
}

// Reads a PDF's text into rows of cells, using where words sit on the page.
// pdf.js 4.10 (hosted in vendor/), with script evaluation turned off for safety.
async function pdfToRows(src) {
  const lib = await import("./vendor/pdfjs/pdf.min.mjs");
  lib.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  const data = src instanceof Blob ? { data: new Uint8Array(await src.arrayBuffer()) } : { url: src };
  Object.assign(data, { isEvalSupported: false, enableXfa: false });
  const doc = await lib.getDocument(data).promise;
  const rows = [];
  for (let p = 1; p <= Math.min(doc.numPages, 10); p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const lines = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5]), x = it.transform[4];
      let line = lines.find((l) => Math.abs(l.y - y) <= 3);
      if (!line) { line = { y, parts: [] }; lines.push(line); }
      line.parts.push({ x, w: it.width || 0, s: it.str });
    }
    lines.sort((a, b) => b.y - a.y);
    for (const l of lines) {
      l.parts.sort((a, b) => a.x - b.x);
      const cells = []; let last = null;
      for (const pt of l.parts) {
        if (last && pt.x - (last.x + last.w) < 6) cells[cells.length - 1] += (pt.x - (last.x + last.w) > 1 ? " " : "") + pt.s;
        else cells.push(pt.s);
        last = pt;
      }
      rows.push(cells.map((c) => c.trim()));
    }
  }
  return rows;
}

// Minimal, safe .xlsx reader: an .xlsx file is a zip of XML files. Reads the first sheet's cells
// (text and numbers only, no formulas run). Replaces the SheetJS library, which has known flaws.
export async function readXlsx(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("That isn't an Excel (.xlsx) file.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = {};
  for (let k = 0; k < count && p + 46 <= u8.length; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    files[new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl))] = { method, csize, usize, off };
    p += 46 + nl + el + cl;
  }
  const read = async (name) => {
    const f = files[name];
    if (!f) return null;
    if (f.usize > 50 * 1024 * 1024) throw new Error("That spreadsheet is too large.");
    const start = f.off + 30 + dv.getUint16(f.off + 26, true) + dv.getUint16(f.off + 28, true);
    const raw = u8.subarray(start, start + f.csize);
    if (f.method === 0) return new TextDecoder().decode(raw);
    if (f.method !== 8 || typeof DecompressionStream === "undefined") throw new Error("This phone can't open that spreadsheet. Save it as CSV and try again.");
    const out = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
    return new TextDecoder().decode(out);
  };
  const xml = (t) => new DOMParser().parseFromString(t, "application/xml");
  const ss = await read("xl/sharedStrings.xml");
  const shared = ss ? [...xml(ss).getElementsByTagName("si")].map((si) => [...si.getElementsByTagName("t")].map((t) => t.textContent).join("")) : [];
  const sheet = files["xl/worksheets/sheet1.xml"] ? "xl/worksheets/sheet1.xml" : Object.keys(files).filter((f) => /^xl\/worksheets\/[^/]+\.xml$/.test(f)).sort()[0];
  if (!sheet) throw new Error("No sheet found in that file.");
  const col = (ref) => { const m = /^([A-Z]+)/.exec(ref || ""); if (!m) return -1; let n = 0; for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
  const rows = [];
  for (const row of xml(await read(sheet)).getElementsByTagName("row")) {
    const r = [];
    for (const c of row.getElementsByTagName("c")) {
      const t = c.getAttribute("t"), v = c.getElementsByTagName("v")[0]?.textContent ?? "";
      const val = t === "s" ? shared[Number(v)] ?? "" : t === "inlineStr" ? [...c.getElementsByTagName("t")].map((x) => x.textContent).join("") : v;
      const i = col(c.getAttribute("r"));
      r[i >= 0 ? i : r.length] = val;
    }
    rows.push(Array.from(r, (x) => x ?? ""));
  }
  return rows;
}
