// ELI (Estimated Line Items) tab on a job. Bosses only.
// Shows the line items from every estimate linked to this job (typed in or imported from
// QuickBooks), and turns them into tasks assigned to crew. Each task remembers the line item
// it came from (tasks.estimate_item_id), so an item is never made into a task twice.
import * as api from "./api.js";
import {
  html, useState, useEffect, useMemo,
  S, useStore, act, toast, isBoss, activePeople, crewOf, assigneesOf, go,
  addDays, isoDate, parseDate, today, fmtDate,
  TASK_STATUS, I, AvatarStack, Sheet, Field, PeoplePicker, Empty,
} from "./lib.js";
import { TaskSheet } from "./job.js";
import { itemLabel } from "./items.js";

const money = (n) => "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Crew-facing text never carries dollar amounts (QuickBooks descriptions sometimes include them)
export const noMoney = (t) => String(t || "").replace(/\$\s?\d[\d,]*(\.\d{1,2})?/g, "").replace(/[ \t]{2,}/g, " ").trim();
const DAYMS = 86400000;
const nDays = (a, b) => Math.round((parseDate(b) - parseDate(a)) / DAYMS) + 1;
const plusDays = (d, n) => isoDate(addDays(parseDate(d), n));
const lenText = (n) => (n % 7 === 0 ? `${n / 7} ${n === 7 ? "week" : "weeks"}` : `${n} ${n === 1 ? "day" : "days"}`);
export function spanText(t) {
  if (t.start_date && t.due_date) return `${fmtDate(t.start_date)}${t.due_date !== t.start_date ? " – " + fmtDate(t.due_date) : ""} · ${lenText(nDays(t.start_date, t.due_date))}`;
  if (t.due_date) return `Due ${fmtDate(t.due_date)}`;
  return "";
}

// Start date + how long. Returns the finish date through onChange.
function SpanFields({ start, setStart, len, setLen, unit, setUnit, label = "Starts" }) {
  const days = Math.max(0, Number(len) || 0) * (unit === "weeks" ? 7 : 1);
  return html`<div>
    <div class="span-row">
      <${Field} label=${label}><input type="date" value=${start} onInput=${(e) => setStart(e.target.value)} /></${Field}>
      <${Field} label="How long"><div class="row" style="gap:6px">
        <input type="number" inputmode="numeric" min="1" max="365" value=${len} onInput=${(e) => setLen(e.target.value)} aria-label="Length" style="width:76px" />
        <select value=${unit} onChange=${(e) => setUnit(e.target.value)} aria-label="Days or weeks"><option value="days">days</option><option value="weeks">weeks</option></select>
      </div></${Field}>
    </div>
    <div class="chips" style="margin:-2px 0 8px">${[[1, "days", "1 day"], [2, "days", "2 days"], [3, "days", "3 days"], [5, "days", "5 days"], [1, "weeks", "1 week"], [2, "weeks", "2 weeks"]].map(([n, u, l]) =>
      html`<button type="button" key=${l} class="chip ${Number(len) === n && unit === u ? "on" : ""}" onClick=${() => { setLen(String(n)); setUnit(u); }}>${l}</button>`)}</div>
    ${start && days > 0 && html`<p class="small muted" style="margin:0 0 12px">Finishes ${fmtDate(plusDays(start, days - 1), { weekday: "short", month: "short", day: "numeric" })}</p>`}
  </div>`;
}

const qtyText = (q) => { const n = Number(q); return Number.isInteger(n) ? String(n) : String(+n.toFixed(3)); };

export function EtiTab({ job }) {
  const s = useStore();
  const [state, setState] = useState({ ests: [], items: [], others: [], loaded: false, failed: false });
  const [picked, setPicked] = useState([]);
  const [making, setMaking] = useState(null);   // list of items to turn into tasks
  const [openTask, setOpenTask] = useState(null);
  const [spanFor, setSpanFor] = useState(null);
  const [linkId, setLinkId] = useState("");

  async function load() {
    try {
      const all = await api.list("estimates", { order: ["created_at", false] });
      const ests = all.filter((e) => e.job_id === job.id);
      const items = ests.length ? await api.list("estimate_items", { in: { estimate_id: ests.map((e) => e.id) }, order: ["sort_order"] }) : [];
      const others = all.filter((e) => !e.job_id && e.status !== "declined");
      setState({ ests, items, others, loaded: true, failed: false });
    } catch (e) {
      console.error(e);
      setState((st) => ({ ...st, loaded: true, failed: true }));
    }
  }
  useEffect(() => { load(); }, [job.id]);

  // Which task (if any) each line item has become
  const taskByItem = useMemo(() => {
    const m = {};
    for (const t of s.tasks) if (t.estimate_item_id && t.job_id === job.id) m[t.estimate_item_id] = t;
    return m;
  }, [s.tasks, job.id]);

  if (!isBoss()) return html`<${Empty} title="Bosses only" text="Line items are managed by your boss. Your tasks are in the Tasks tab." />`;
  if (!state.loaded) return html`<div class="center muted" style="padding:30px">Loading line items…</div>`;
  if (state.failed) return html`<${Empty} title="Couldn't load line items" text="Check your signal and try again."><button class="btn" onClick=${load}>Retry</button></${Empty}>`;

  async function linkEstimate() {
    if (!linkId) return toast("Pick an estimate first", "error");
    if (await act(() => api.update("estimates", { id: linkId }, { job_id: job.id }), "Estimate linked to this job")) { setLinkId(""); load(); }
  }
  const linkBox = (first) => state.others.length > 0 && html`<div class="card eti-link">
      <strong>${first ? "Link an estimate to this job" : "Link another estimate"}</strong>
      <p class="small muted" style="margin:4px 0 10px">Its line items will show here, ready to become tasks.</p>
      <div class="row">
        <select class="grow" value=${linkId} onChange=${(e) => setLinkId(e.target.value)} aria-label="Estimate">
          <option value="">Choose an estimate…</option>
          ${state.others.map((e) => html`<option key=${e.id} value=${e.id}>${e.number ? "#" + e.number + " · " : ""}${e.title}</option>`)}
        </select>
        <button class="btn" onClick=${linkEstimate}>Link</button>
      </div>
    </div>`;

  if (!state.ests.length) {
    return html`<div>
      <${Empty} icon=${I.estimate} title="No estimate linked to this job"
        text="Approving an estimate links it automatically. You can also link one below, then import its line items from QuickBooks in Estimates." />
      ${linkBox(true)}
      ${!state.others.length && html`<div class="center"><button class="btn ghost" onClick=${() => go("/estimates")}>Go to Estimates</button></div>`}
    </div>`;
  }

  const open = state.items.filter((it) => !taskByItem[it.id]);
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const nTasks = state.items.length - open.length;

  return html`<div class="eti">
    <div class="eti-head">
      <div>
        <strong>Estimated Line Items</strong>
        <div class="small muted">${state.items.length} item${state.items.length === 1 ? "" : "s"} · ${nTasks} made into tasks</div>
      </div>
      ${open.length > 0 && html`<button class="btn sm ghost" onClick=${() => setPicked(picked.length === open.length ? [] : open.map((i) => i.id))}>
        ${picked.length === open.length ? "Clear" : "Select all"}</button>`}
    </div>

    ${state.ests.map((est) => {
      const items = state.items.filter((it) => it.estimate_id === est.id);
      const total = items.reduce((a, it) => a + Number(it.amount || 0), 0);
      return html`<section key=${est.id} class="eti-est">
        <div class="section-title"><h3>${est.number ? "#" + est.number + " · " : ""}${est.title}</h3>
          <span class="small muted">${items.length ? money(total) : ""}</span></div>
        ${!items.length && html`<div class="card small muted">No line items on this estimate yet. Open it in <a href="#/estimates">Estimates</a> and use <strong>Import from QuickBooks</strong> or <strong>Add line item</strong>.</div>`}
        ${items.map((it) => {
          const t = taskByItem[it.id];
          const who = t ? assigneesOf(t.id) : [];
          const on = picked.includes(it.id);
          const lb = itemLabel(it);
          return html`<div key=${it.id} class="eti-item ${t ? "is-task" : ""} ${on ? "on" : ""}">
            ${t ? html`<span class="eti-check done" aria-hidden="true">${I.check}</span>`
              : html`<button class="eti-check ${on ? "on" : ""}" aria-label=${(on ? "Unselect " : "Select ") + lb.title} onClick=${() => toggle(it.id)}>${on ? I.check : ""}</button>`}
            <button class="eti-main" onClick=${() => (t ? setOpenTask(t) : toggle(it.id))}>
              <span class="eti-name">${lb.title}</span>
              ${lb.detail && lb.detail !== lb.title && html`<span class="eti-desc">${lb.detail}</span>`}
              <span class="eti-sub">
                <span>${qtyText(it.qty)} × ${money(it.rate)} = <strong>${money(it.amount)}</strong></span>
                ${t ? html`<span class="eti-status st-${t.status}">Task · ${TASK_STATUS[t.status]}</span>${!who.length && html`<span class="eti-warn">Nobody assigned</span>`}`
                  : html`<span class="muted">Not a task yet</span>`}
              </span>
            </button>
            ${t && html`<button class="eti-span ${spanText(t) ? "" : "empty"}" onClick=${() => setSpanFor(t)} aria-label=${"Time span for " + lb.title}>${I.calendar}<span>${spanText(t) || "Set time span"}</span></button>`}
            ${t && who.length > 0 && html`<${AvatarStack} ids=${who} max=${3} size=${26} />`}
            ${!t && html`<button class="btn sm ghost eti-one" onClick=${() => setMaking([it])}>Assign</button>`}
          </div>`;
        })}
      </section>`;
    })}

    ${linkBox(false)}

    ${picked.length > 0 && html`<div class="eti-bar">
      <span class="grow"><strong>${picked.length}</strong> selected</span>
      <button class="btn ghost sm" onClick=${() => setPicked([])}>Clear</button>
      <button class="btn" onClick=${() => setMaking(state.items.filter((i) => picked.includes(i.id) && !taskByItem[i.id]))}>${I.plus} Make tasks & assign</button>
    </div>`}

    ${making && html`<${MakeTasksSheet} job=${job} items=${making} onClose=${() => setMaking(null)} onDone=${() => { setMaking(null); setPicked([]); }} />`}
    ${spanFor && html`<${SpanSheet} task=${s.tasks.find((x) => x.id === spanFor.id) || spanFor} job=${job} onClose=${() => setSpanFor(null)} />`}
    ${openTask && html`<${TaskSheet} task=${s.tasks.find((x) => x.id === openTask.id) || openTask} onClose=${() => setOpenTask(null)} />`}
  </div>`;
}

// Turns one or more line items into tasks on this job, assigned to the chosen crew,
// each with an optional time span (start + how long) that shows on the Schedule.
function MakeTasksSheet({ job, items, onClose, onDone }) {
  const s = useStore();
  const [who, setWho] = useState([]);
  const [start, setStart] = useState(() => (job.start_date && job.start_date > today() ? job.start_date : today()));
  const [len, setLen] = useState("");
  const [unit, setUnit] = useState("days");
  const [order, setOrder] = useState("each");   // "each" = one after another, "same" = same dates
  const [busy, setBusy] = useState(false);
  const people = useMemo(() => {
    const crew = new Set(crewOf(job.id));
    return [...activePeople()].sort((a, b) => (crew.has(b.id) - crew.has(a.id)) || a.full_name.localeCompare(b.full_name));
  }, [job.id, s.profiles, s.members]);
  const days = Math.max(0, Math.round(Number(len) || 0)) * (unit === "weeks" ? 7 : 1);
  const many = items.length > 1;

  async function make() {
    if (len && days < 1) return toast("Enter how many days or weeks", "error");
    if (days && !start) return toast("Pick a start date", "error");
    setBusy(true);
    const n = items.length;
    const ok = await act(async () => {
      const base = Date.now();
      const rows = items.map((it, i) => {
        const lb = itemLabel(it);
        const row = {
          job_id: job.id, title: noMoney(lb.title).slice(0, 200) || "Task", description: noMoney(lb.detail) || null,
          priority: 2, status: "todo", sort_order: base + i, created_by: S.me.id, estimate_item_id: it.id, due_date: null,
        };
        if (days) {
          const st = order === "each" && many ? plusDays(start, i * days) : start;
          row.start_date = st; row.due_date = plusDays(st, days - 1);
        }
        return row;
      });
      const made = await api.insert("tasks", rows);
      if (who.length) {
        await api.insert("task_assignments", made.flatMap((t) => who.map((user_id) => ({ task_id: t.id, user_id }))));
        const crew = crewOf(job.id);
        const missing = who.filter((u) => !crew.includes(u) && !s.members.some((m) => m.job_id === job.id && m.user_id === u));
        if (missing.length) await api.insert("job_members", missing.map((user_id) => ({ job_id: job.id, user_id, status: "approved", added_by: S.me.id })));
      }
    }, n === 1 ? "Task created" : `${n} tasks created`);
    setBusy(false);
    if (ok) onDone();
  }

  return html`<${Sheet} title=${many ? `Make ${items.length} tasks` : "Make a task"} onClose=${onClose}
    footer=${html`<button class="btn ghost" onClick=${onClose}>Cancel</button>
      <button class="btn" disabled=${busy} onClick=${make}>${busy ? "Saving…" : who.length ? "Create & assign" : "Create tasks"}</button>`}>
    <ul class="eti-list">${items.slice(0, 8).map((it) => html`<li key=${it.id}>${itemLabel(it).title}</li>`)}
      ${items.length > 8 && html`<li class="muted">…and ${items.length - 8} more</li>`}</ul>
    <p class="small muted" style="margin:6px 0 14px">Each line item becomes its own task on <strong>${job.title}</strong>. The crew sees the task and its details, never prices or dollar amounts.</p>
    <${Field} label="Assign to"><${PeoplePicker} value=${who} onChange=${setWho} people=${people} /></${Field}>
    <div class="field-label" style="margin-top:4px">Time span <span class="muted" style="font-weight:500">(optional, shows on the Schedule)</span></div>
    <${SpanFields} start=${start} setStart=${setStart} len=${len} setLen=${setLen} unit=${unit} setUnit=${setUnit} label=${many && order === "each" ? "First one starts" : "Starts"} />
    ${many && days > 0 && html`<${Field} label="Scheduling"><div class="seg">
      <button type="button" class=${order === "each" ? "on" : ""} onClick=${() => setOrder("each")}>One after another</button>
      <button type="button" class=${order === "same" ? "on" : ""} onClick=${() => setOrder("same")}>All at once</button></div>
      <p class="small muted" style="margin:6px 0 0">${order === "each"
        ? `Each takes ${lenText(days)}, back to back: all ${items.length} done by ${fmtDate(plusDays(start, items.length * days - 1))}.`
        : `All ${items.length} run ${fmtDate(start)} – ${fmtDate(plusDays(start, days - 1))}.`}</p></${Field}>`}
    ${!who.length && html`<p class="small muted">You can leave "Assign to" empty and assign people later from the Tasks tab.</p>`}
  </${Sheet}>`;
}

// Change (or clear) the time span of a task that came from a line item.
function SpanSheet({ task, job, onClose }) {
  const startInit = task.start_date || task.due_date || (job.start_date && job.start_date > today() ? job.start_date : today());
  const lenInit = task.start_date && task.due_date ? nDays(task.start_date, task.due_date) : 1;
  const [start, setStart] = useState(startInit);
  const [len, setLen] = useState(String(lenInit % 7 === 0 ? lenInit / 7 : lenInit));
  const [unit, setUnit] = useState(lenInit % 7 === 0 ? "weeks" : "days");
  const days = Math.max(0, Math.round(Number(len) || 0)) * (unit === "weeks" ? 7 : 1);
  async function save(clear) {
    if (!clear && (!start || days < 1)) return toast("Pick a start date and how long", "error");
    const patch = clear ? { start_date: null, due_date: null } : { start_date: start, due_date: plusDays(start, days - 1) };
    if (await act(() => api.update("tasks", { id: task.id }, patch), clear ? "Dates cleared" : "Time span saved")) onClose();
  }
  return html`<${Sheet} title="Time span" onClose=${onClose}
    footer=${html`${(task.start_date || task.due_date) && html`<button class="btn ghost" onClick=${() => save(true)}>Clear dates</button>`}
      <button class="btn ghost" onClick=${onClose}>Cancel</button><button class="btn" onClick=${() => save(false)}>Save</button>`}>
    <p style="margin:0 0 12px"><strong>${task.title}</strong></p>
    <${SpanFields} start=${start} setStart=${setStart} len=${len} setLen=${setLen} unit=${unit} setUnit=${setUnit} />
    <p class="small muted" style="margin:0">Shows on the Schedule calendar under <strong>Line items</strong>, and on this job's Gantt chart.</p>
  </${Sheet}>`;
}
