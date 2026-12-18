// ELI (Estimated Line Items) tab on a job. Bosses only.
// Shows the line items from every estimate linked to this job (typed in or imported from
// QuickBooks), and turns them into tasks assigned to crew. Each task remembers the line item
// it came from (tasks.estimate_item_id), so an item is never made into a task twice.
import * as api from "./api.js";
import {
  html, useState, useEffect, useMemo,
  S, useStore, act, toast, isBoss, activePeople, crewOf, assigneesOf, go,
  TASK_STATUS, I, AvatarStack, Sheet, Field, PeoplePicker, Empty,
} from "./lib.js";
import { TaskSheet } from "./job.js";

const money = (n) => "$" + Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyText = (q) => { const n = Number(q); return Number.isInteger(n) ? String(n) : String(+n.toFixed(3)); };

export function EtiTab({ job }) {
  const s = useStore();
  const [state, setState] = useState({ ests: [], items: [], others: [], loaded: false, failed: false });
  const [picked, setPicked] = useState([]);
  const [making, setMaking] = useState(null);   // list of items to turn into tasks
  const [openTask, setOpenTask] = useState(null);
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
          return html`<div key=${it.id} class="eti-item ${t ? "is-task" : ""} ${on ? "on" : ""}">
            ${t ? html`<span class="eti-check done" aria-hidden="true">${I.check}</span>`
              : html`<button class="eti-check ${on ? "on" : ""}" aria-label=${on ? "Unselect " + it.name : "Select " + it.name} onClick=${() => toggle(it.id)}>${on ? I.check : ""}</button>`}
            <button class="eti-main" onClick=${() => (t ? setOpenTask(t) : toggle(it.id))}>
              <span class="eti-name">${it.name}</span>
              ${it.description && html`<span class="eti-desc">${it.description}</span>`}
              <span class="eti-sub">
                <span>${qtyText(it.qty)} × ${money(it.rate)} = <strong>${money(it.amount)}</strong></span>
                ${t ? html`<span class="eti-status st-${t.status}">Task · ${TASK_STATUS[t.status]}</span>${!who.length && html`<span class="eti-warn">Nobody assigned</span>`}`
                  : html`<span class="muted">Not a task yet</span>`}
              </span>
            </button>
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
    ${openTask && html`<${TaskSheet} task=${s.tasks.find((x) => x.id === openTask.id) || openTask} onClose=${() => setOpenTask(null)} />`}
  </div>`;
}

// Turns one or more line items into tasks on this job, assigned to the chosen crew.
function MakeTasksSheet({ job, items, onClose, onDone }) {
  const s = useStore();
  const [who, setWho] = useState([]);
  const [start, setStart] = useState("");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const people = useMemo(() => {
    const crew = new Set(crewOf(job.id));
    return [...activePeople()].sort((a, b) => (crew.has(b.id) - crew.has(a.id)) || a.full_name.localeCompare(b.full_name));
  }, [job.id, s.profiles, s.members]);

  async function make() {
    if (start && due && start > due) return toast("The start date is after the due date.", "error");
    setBusy(true);
    const n = items.length;
    const ok = await act(async () => {
      const base = Date.now();
      const rows = items.map((it, i) => {
        const row = {
          job_id: job.id, title: it.name.slice(0, 200), description: it.description || null,
          priority: 2, status: "todo", sort_order: base + i, created_by: S.me.id, estimate_item_id: it.id,
          due_date: due || null,
        };
        if (start) row.start_date = start;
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

  return html`<${Sheet} title=${items.length === 1 ? "Make a task" : `Make ${items.length} tasks`} onClose=${onClose}
    footer=${html`<button class="btn ghost" onClick=${onClose}>Cancel</button>
      <button class="btn" disabled=${busy} onClick=${make}>${busy ? "Saving…" : who.length ? "Create & assign" : "Create tasks"}</button>`}>
    <ul class="eti-list">${items.slice(0, 8).map((it) => html`<li key=${it.id}>${it.name}</li>`)}
      ${items.length > 8 && html`<li class="muted">…and ${items.length - 8} more</li>`}</ul>
    <p class="small muted" style="margin:6px 0 14px">Each line item becomes its own task on <strong>${job.title}</strong>. The crew sees the task and its details, never the prices.</p>
    <${Field} label="Assign to"><${PeoplePicker} value=${who} onChange=${setWho} people=${people} /></${Field}>
    <div class="gantt-dates">
      <${Field} label="Start date (optional)"><input type="date" value=${start} onInput=${(e) => setStart(e.target.value)} /></${Field}>
      <${Field} label="Due date (optional)"><input type="date" value=${due} min=${start || undefined} onInput=${(e) => setDue(e.target.value)} /></${Field}>
    </div>
    ${!who.length && html`<p class="small muted">You can leave this empty and assign people later from the Tasks tab.</p>`}
  </${Sheet}>`;
}
