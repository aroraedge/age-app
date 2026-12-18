// Gantt chart for a job's tasks (Tasks tab → "Gantt").
// Each dated task is a bar from its start date to its due date, measured in weeks from the
// job's start. Bosses build it fast: type a phase, pick a length, press Enter — each new bar
// starts where the last one ended. Drag a bar to move it, drag its right edge to change its length,
// or tap it to edit the dates.
import * as api from "./api.js";
import {
  html, useState, useRef, useMemo,
  useStore, act, loadAll, toast, isBoss, tasksOf, assigneesOf, person, firstName, today, fmtDate, addDays, isoDate,
  TASK_STATUS, I, Sheet, Field, Confirm,
} from "./lib.js";

const DAY = 86400000;
const toDay = (s) => Math.round(new Date(s + "T12:00:00").getTime() / DAY);
const fromDay = (n) => isoDate(new Date(n * DAY));
const span = (t) => {
  const a = t.start_date || t.due_date;
  const b = t.due_date || t.start_date;
  if (!a) return null;
  const s = toDay(a), e = toDay(b);
  return s <= e ? [s, e] : [e, s];
};
const lenLabel = (days) => (days % 7 === 0 ? `${days / 7} wk` : days >= 7 ? `${(days / 7).toFixed(1)} wk` : `${days} ${days === 1 ? "day" : "days"}`);
const friendly = (e) => (/start_date/.test(e?.message || "") ? "The Gantt chart needs database update 08. Ask a boss to run it in Supabase." : e?.message || "Couldn't save");

export function GanttView({ job, onOpenTask }) {
  const s = useStore();
  const boss = isBoss();
  const [drag, setDragState] = useState(null); // { id, mode, x0, s, e, ds, moved, pxPerDay }
  const dragRef = useRef(null);
  const setDrag = (v) => { dragRef.current = v; setDragState(v); };
  const [edit, setEdit] = useState(null);
  const [scale, setScale] = useState(() => { try { return localStorage.getItem("ganttScale") || "weeks"; } catch (_) { return "weeks"; } });
  const setScaleSaved = (v) => { setScale(v); try { localStorage.setItem("ganttScale", v); } catch (_) { /* ignore */ } };

  const all = tasksOf(job.id);
  const dated = all.map((t) => ({ t, sp: span(t) })).filter((x) => x.sp)
    .sort((a, b) => a.sp[0] - b.sp[0] || a.sp[1] - b.sp[1] || a.t.sort_order - b.t.sort_order);
  const undated = all.filter((t) => !span(t));

  // Chart range: from the job start (or the first bar) to the job finish (or the last bar), at least 4 weeks.
  const range = useMemo(() => {
    const starts = dated.map((x) => x.sp[0]), ends = dated.map((x) => x.sp[1]);
    const origin = job.start_date ? toDay(job.start_date) : starts.length ? Math.min(...starts) : toDay(today());
    const from = Math.min(origin, ...starts);
    const last = Math.max(job.end_date ? toDay(job.end_date) : -Infinity, ...ends, from + 27);
    return { from, origin, days: Math.ceil((last + 1 - from) / 7) * 7 };
  }, [job.start_date, job.end_date, s.tasks]);

  const pct = (day) => ((day - range.from) / range.days) * 100;
  const step = range.days / 7 <= 8 ? 1 : range.days / 7 <= 16 ? 2 : range.days / 7 <= 40 ? 4 : 8;
  const ticks = [];
  for (let w = 0; w * 7 <= range.days; w += step) ticks.push(range.from + w * 7);
  const tickLabel = (day) => (scale === "weeks" ? String(Math.round((day - range.origin) / 7)) : fmtDate(fromDay(day)));
  const now = toDay(today());
  const finish = job.end_date ? toDay(job.end_date) : null;
  const showNow = now >= range.from && now <= range.from + range.days;

  // ---------- drag to move / resize (bosses)
  function down(e, x, mode) {
    if (!boss) return;
    e.stopPropagation();
    const bar = e.currentTarget.closest(".gantt-bar");
    bar.setPointerCapture?.(e.pointerId);
    const pxPerDay = bar.parentElement.clientWidth / range.days;
    setDrag({ id: x.t.id, mode, x0: e.clientX, s: x.sp[0], e: x.sp[1], ds: 0, moved: false, pxPerDay });
  }
  function move(e) {
    const drag = dragRef.current;
    if (!drag) return;
    const d = Math.round((e.clientX - drag.x0) / drag.pxPerDay);
    const moved = drag.moved || Math.abs(e.clientX - drag.x0) > 5;
    if (d !== drag.ds || moved !== drag.moved) setDrag({ ...drag, ds: d, moved });
  }
  async function up(x) {
    const d = dragRef.current;
    setDrag(null);
    if (!d) return;
    if (!d.moved || d.ds === 0) { if (!d.moved) setEdit(x.t); return; }
    const ns = d.mode === "move" ? d.s + d.ds : d.s;
    const ne = Math.max(ns, d.e + d.ds);
    try {
      await api.update("tasks", { id: x.t.id }, { start_date: fromDay(ns), due_date: fromDay(ne) });
      await loadAll();
    } catch (err) { toast(friendly(err), "error"); }
  }
  const live = (x) => {
    if (!drag || drag.id !== x.t.id) return x.sp;
    return drag.mode === "move" ? [x.sp[0] + drag.ds, x.sp[1] + drag.ds] : [x.sp[0], Math.max(x.sp[0], x.sp[1] + drag.ds)];
  };

  return html`<div class="gantt">
    <div class="row spread" style="margin-bottom:10px;gap:10px;flex-wrap:wrap">
      <div class="small muted">${dated.length ? `${dated.length} ${dated.length === 1 ? "task" : "tasks"} on the chart${boss ? " · drag a bar to move it, drag its end to change length" : ""}` : "No dated tasks yet"}</div>
      <div class="seg gantt-scale" role="group" aria-label="Chart labels">
        <button class=${scale === "weeks" ? "on" : ""} onClick=${() => setScaleSaved("weeks")}>Weeks</button>
        <button class=${scale === "dates" ? "on" : ""} onClick=${() => setScaleSaved("dates")}>Dates</button>
      </div>
    </div>

    <div class="gantt-scroll">
      <div class="gantt-grid" style=${`--days:${range.days}`}>
        <div class="gantt-head-label"></div>
        <div class="gantt-head">
          <div class="gantt-axis-title">${scale === "weeks" ? "Construction weeks" : "Dates"}</div>
          <div class="gantt-ticks">${ticks.map((d) => html`<span key=${d} style=${`left:${pct(d)}%`}>${tickLabel(d)}</span>`)}</div>
        </div>

        ${dated.map((x) => {
          const [a, b] = live(x);
          const late = x.t.status !== "done" && x.sp[1] < now;
          const who = assigneesOf(x.t.id).map((u) => firstName(person(u))).filter(Boolean).join(", ");
          return html`<button key=${"l" + x.t.id} class="gantt-label" onClick=${() => (boss ? setEdit(x.t) : onOpenTask(x.t))}>
              <span class="gantt-name">${x.t.status === "done" ? "✓ " : ""}${x.t.title}</span>
              ${who && html`<span class="gantt-who">${who}</span>`}</button>
            <div key=${"r" + x.t.id} class="gantt-row">
              ${ticks.map((d) => html`<i key=${d} class="gantt-line" style=${`left:${pct(d)}%`}></i>`)}
              ${showNow && html`<i class="gantt-now" style=${`left:${pct(now)}%`}></i>`}
              ${finish !== null && html`<i class="gantt-end" style=${`left:${pct(finish + 1)}%`}></i>`}
              <div class="gantt-bar ${x.t.status} ${late ? "late" : ""} ${drag?.id === x.t.id ? "dragging" : ""} ${boss ? "editable" : ""}"
                style=${`left:${pct(a)}%;width:${Math.max(((b - a + 1) / range.days) * 100, 1.2)}%`}
                title=${`${x.t.title}: ${fmtDate(fromDay(a))} – ${fmtDate(fromDay(b))} (${lenLabel(b - a + 1)})`}
                onPointerDown=${(e) => down(e, x, "move")} onPointerMove=${move} onPointerUp=${() => up(x)} onPointerCancel=${() => setDrag(null)}
                onClick=${(e) => { if (!boss) { e.stopPropagation(); onOpenTask(x.t); } }}>
                ${drag?.id === x.t.id && drag.moved && html`<span class="gantt-tip">${fmtDate(fromDay(a))} – ${fmtDate(fromDay(b))}</span>`}
                ${boss && html`<span class="gantt-handle" aria-hidden="true" onPointerDown=${(e) => down(e, x, "resize")}></span>`}
              </div>
            </div>`;
        })}

        <div class="gantt-foot-label"></div>
        <div class="gantt-foot">
          ${showNow && html`<span class="gantt-now-label" style=${`left:${pct(now)}%`}>Today</span>`}
          ${finish !== null && html`<span class="gantt-finish" style=${`left:${pct(finish + 1)}%`}>Job complete · ${fmtDate(job.end_date)}</span>`}
        </div>
      </div>
    </div>

    <div class="gantt-legend small muted">
      <span><i class="sw todo"></i>To do</span><span><i class="sw in_progress"></i>Doing</span><span><i class="sw done"></i>Done</span><span><i class="sw late"></i>Running late</span>
    </div>

    ${boss && html`<${QuickAdd} job=${job} dated=${dated} />`}

    ${undated.length > 0 && html`<div style="margin-top:18px">
      <div class="section-title"><h3>Not on the chart yet · ${undated.length}</h3></div>
      <div class="list">${undated.map((t) => html`<div class="li" key=${t.id}>
        <span class="grow" style="min-width:0"><strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${t.title}</strong>
          <span class="small">${TASK_STATUS[t.status]} · no dates</span></span>
        ${boss ? html`<button class="btn ghost" onClick=${() => setEdit(t)}>Add dates</button>` : html`<button class="btn ghost" onClick=${() => onOpenTask(t)}>Open</button>`}
      </div>`)}</div></div>`}

    ${edit && html`<${DatesSheet} task=${edit} job=${job} dated=${dated} onClose=${() => setEdit(null)} onMore=${() => { const t = edit; setEdit(null); onOpenTask(t); }} />`}
  </div>`;
}

// "Foundations · 2 weeks · Enter" — each new bar starts the day after the last one ends.
function QuickAdd({ job, dated }) {
  const s = useStore();
  const lastEnd = dated.length ? Math.max(...dated.map((x) => x.sp[1])) : null;
  const defStart = lastEnd !== null ? fromDay(lastEnd + 1) : job.start_date || today();
  const [name, setName] = useState("");
  const [len, setLen] = useState(1);
  const [unit, setUnit] = useState("weeks");
  const [start, setStart] = useState("");
  const [busy, setBusy] = useState(false);
  const startDay = start || defStart;
  const days = Math.max(1, Math.round(Number(len) || 1) * (unit === "weeks" ? 7 : 1));
  const end = fromDay(toDay(startDay) + days - 1);

  async function add(e) {
    e.preventDefault();
    if (!name.trim()) return toast("Name the phase or task", "error");
    setBusy(true);
    try {
      await api.insert("tasks", { job_id: job.id, title: name.trim(), priority: 2, status: "todo", start_date: startDay, due_date: end, sort_order: Date.now(), created_by: s.me.id });
      await loadAll();
      setName(""); setStart("");
      toast(`Added · ${fmtDate(startDay)} – ${fmtDate(end)}`);
    } catch (err) { toast(friendly(err), "error"); }
    setBusy(false);
  }

  return html`<form class="gantt-add" onSubmit=${add}>
    <div class="gantt-add-title">Add to the chart</div>
    <input type="text" placeholder="Phase or task (e.g. Foundations)" value=${name} onInput=${(e) => setName(e.target.value)} aria-label="Phase or task name" />
    <div class="gantt-add-row">
      <label class="gantt-add-field"><span>Starts</span><input type="date" value=${startDay} onInput=${(e) => setStart(e.target.value)} /></label>
      <label class="gantt-add-field gantt-len"><span>Length</span>
        <span class="gantt-len-in"><input type="number" min="1" inputmode="numeric" value=${len} onInput=${(e) => setLen(e.target.value)} />
        <select value=${unit} onChange=${(e) => setUnit(e.target.value)}><option value="days">days</option><option value="weeks">weeks</option></select></span></label>
      <button class="btn" disabled=${busy}>${I.plus} Add</button>
    </div>
    <div class="small muted">Finishes ${fmtDate(end, { weekday: "short", month: "short", day: "numeric" })}.${lastEnd !== null && !start ? " Starts right after the last bar." : ""}</div>
  </form>`;
}

function DatesSheet({ task, job, dated, onClose, onMore }) {
  const sp = span(task);
  const lastEnd = dated.length ? Math.max(...dated.map((x) => x.sp[1])) : null;
  const [start, setStart] = useState(sp ? fromDay(sp[0]) : lastEnd !== null ? fromDay(lastEnd + 1) : job.start_date || today());
  const [end, setEnd] = useState(sp ? fromDay(sp[1]) : "");
  const [status, setStatus] = useState(task.status);
  const [confirmDel, setConfirmDel] = useState(false);
  const days = end ? toDay(end) - toDay(start) + 1 : null;
  const setLength = (n) => setEnd(fromDay(toDay(start) + n - 1));

  async function save() {
    if (!end) return toast("Pick a finish date or a length", "error");
    if (toDay(end) < toDay(start)) return toast("Finish can't be before the start", "error");
    try {
      await api.update("tasks", { id: task.id }, { start_date: start, due_date: end, status });
      await loadAll(); toast("Saved");
      onClose();
    } catch (err) { toast(friendly(err), "error"); }
  }

  return html`<${Sheet} title=${task.title} onClose=${onClose}
    footer=${html`<button class="icon-btn" onClick=${() => setConfirmDel(true)} aria-label="Delete task">${I.trash}</button>
      <button class="btn ghost" onClick=${onMore}>More details</button><button class="btn" onClick=${save}>Save</button>`}>
    <div class="gantt-dates">
      <${Field} label="Starts"><input type="date" value=${start} onInput=${(e) => { const v = e.target.value; if (end && days) setEnd(fromDay(toDay(v) + days - 1)); setStart(v); }} /></${Field}>
      <${Field} label="Finishes"><input type="date" value=${end} min=${start} onInput=${(e) => setEnd(e.target.value)} /></${Field}>
    </div>
    <div class="chips" style="margin:-4px 0 14px">${[[1, "1 day"], [3, "3 days"], [7, "1 week"], [14, "2 weeks"], [21, "3 weeks"], [28, "4 weeks"]].map(([n, l]) =>
      html`<button type="button" key=${n} class="chip ${days === n ? "on" : ""}" onClick=${() => setLength(n)}>${l}</button>`)}</div>
    ${days && days > 0 && html`<p class="small muted" style="margin-top:-6px">${lenLabel(days)} · week ${Math.floor((toDay(start) - (job.start_date ? toDay(job.start_date) : toDay(start))) / 7)} of the job</p>`}
    <${Field} label="Status"><div class="seg">${Object.entries(TASK_STATUS).map(([k, l]) => html`<button type="button" key=${k} class=${status === k ? "on" : ""} onClick=${() => setStatus(k)}>${l}</button>`)}</div></${Field}>
    ${confirmDel && html`<${Confirm} title="Delete this task?" text=${`“${task.title}” will be removed for everyone.`} onClose=${() => setConfirmDel(false)}
      onOk=${async () => { if (await act(() => api.remove("tasks", { id: task.id }), "Task deleted")) onClose(); }} />`}
  </${Sheet}>`;
}
