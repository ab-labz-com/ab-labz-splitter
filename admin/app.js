import { html, render, useState, useEffect, useRef } from './preact.js';
import { srm } from './srm.js';

// ---- Helpers

const num = s => { const t = String(s).trim().replace(',', '.'); return /^\d+(\.\d+)?$/.test(t) && +t <= 100 ? +t : NaN; };
const fmt = n => Math.round(n).toLocaleString('en-US');
const pct = n => +n.toFixed(2) + '%';
const date = v => new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const total = list => list.reduce((a, n) => a + (n || 0), 0);
const even = n => { const b = Math.floor(100 / n); return Array.from({ length: n }, (_, i) => String(b + (i < 100 - b * n ? 1 : 0))); };
const letter = i => (i > 25 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + i % 26);
const go = path => { location.hash = '#/' + path; };
const layerFree = layer => Math.max(0, +(100 - total(layer.running.map(t => t.share))).toFixed(2));

// ab-11jd2-das123as-dxv: 5, 8 and 3 random characters
function newUid() {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789', part = n => {
    let s = '';
    while (s.length < n) { const [b] = crypto.getRandomValues(new Uint8Array(1)); if (b < 252) s += abc[b % 36]; }
    return s;
  };
  return `ab-${part(5)}-${part(8)}-${part(3)}`;
}

let toast = () => {}, askLogin = () => {};

async function api(method, path, body) {
  let res, data;
  try {
    res = await fetch('api/' + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    data = await res.json();
  } catch { throw new Error('No answer from the splitter. Check that it is running.'); }
  if (res.status === 401) askLogin();
  if (!res.ok) throw new Error(data.error);
  return data;
}

// Runs an action once at a time and shows its error as a toast
function useAction() {
  const [busy, setBusy] = useState(false);
  const act = async fn => {
    setBusy(true);
    try { await fn(); } catch (e) { toast(e.message, true); }
    setBusy(false);
  };
  return [busy, act];
}

// Loads data for a page. Old answers that arrive late are ignored
function useLoad(fn, deps) {
  const [state, set] = useState({}), [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    fn().then(data => live && set({ data }), e => live && set(s => ({ data: s.data, error: e.message })));
    return () => { live = false; };
  }, [...deps, n]);
  return [state.data, () => setN(x => x + 1), state.error];
}

async function copy(value, label) {
  let ok = false;
  try { await navigator.clipboard.writeText(value); ok = true; } catch {
    // Older way: the clipboard API does not work on plain http
    const back = document.activeElement, el = document.createElement('textarea');
    el.value = value; el.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.append(el); el.select();
    try { ok = document.execCommand('copy'); } catch {}
    el.remove(); back?.focus({ preventScroll: true });
  }
  toast(ok ? label + ' copied' : 'Could not copy. Select the text and copy it by hand.', !ok);
  return ok;
}

// One colour per layer, away from the blue, orange and grey of the statuses
const PALETTE = [['#d5f0ea', '#0b4f45', '#12806f'], ['#efdcfb', '#5b1f85', '#9440cc'], ['#fbdbe8', '#84194c', '#cf3a7f'], ['#eef0c2', '#4d5200', '#8f9800'], ['#ecdccf', '#5e3417', '#98592c']];
function layerLook(id, deleted) {
  if (deleted || id === 0) return { bg: '#fff', fg: '#4a4a54', border: deleted ? '1px dashed #8b8b96' : '1px solid #a9a9b3', dot: '#a9a9b3' };
  const [bg, fg, dot] = PALETTE[(id - 1) % PALETTE.length];
  return { bg, fg, border: '1px solid ' + bg, dot };
}

// ---- Small parts

const Icon = ({ d, size = 16, color = 'currentColor', width = 2, box = 16 }) => html`<svg aria-hidden="true" width=${size} height=${size} viewBox="0 0 ${box} ${box}" fill="none" stroke=${color} stroke-width=${width} stroke-linecap="round" stroke-linejoin="round" style="flex:none"><path d=${d}></path></svg>`;
const TICK = 'M3 8.500l3.500 3.500L13 4.500';

function CopyId({ uid, name }) {
  const [done, setDone] = useState(false);
  const click = async () => { if (await copy(uid, 'ID')) { setDone(true); setTimeout(() => setDone(false), 2500); } };
  return html`<button class="ic" aria-label=${'Copy ID of ' + (name || 'this experiment')} title="Copy ID" onClick=${click}>${done
    ? html`<${Icon} d=${TICK} color="#2340e0" />`
    : html`<${Icon} width="1.5" d="M7 5.500h5a1.500 1.500 0 0 1 1.500 1.500v5a1.500 1.500 0 0 1-1.500 1.500H7A1.500 1.500 0 0 1 5.500 12V7A1.500 1.500 0 0 1 7 5.500zM10.500 5.500V4A1.500 1.500 0 0 0 9 2.500H4A1.500 1.500 0 0 0 2.500 4v5A1.500 1.500 0 0 0 4 10.500h1.500" />`}</button>`;
}

const Section = ({ title, hint, side, children }) => html`<section class="sec"><div><h2>${title}</h2><p class="muted" style="font-size:15px;max-width:44ch">${hint}</p>${side}</div><div>${children}</div></section>`;
const Back = () => html`<button class="lnk" style="display:inline-flex;align-items:center;gap:8px;min-height:44px;margin:-20px 0 8px" onClick=${() => go('')}><${Icon} d="M13 8H3M7 4L3 8l4 4" />All experiments</button>`;
const Problem = ({ error, retry }) => html`<div class="box" style="padding:48px 24px;text-align:center"><p style="margin-bottom:16px">${error}</p><button class="b" onClick=${retry}>Try again</button></div>`;

function CodeLine({ uid, name }) {
  const code = `experiment.init("${uid}")` + (name.trim() ? ' // ' + name.trim() : '');
  return html`<code class="mono" style="background:#f1f1f4;padding:12px 14px;border-radius:6px;overflow-wrap:anywhere">${code}</code>
    <div class="row"><button class="b" onClick=${() => copy(uid, 'ID')}>Copy ID</button><button class="b" onClick=${() => copy(code, 'Code')}>Copy code</button></div>`;
}

// Focus stays on the button, active is the highlighted option
function Dropdown({ label, options, value, onPick, style, empty = 'Choose' }) {
  const [active, setActive] = useState(null), menu = useRef();
  const open = active !== null, cur = options.findIndex(o => o.v === value), last = options.length - 1;
  const id = 'menu-' + label.toLowerCase().replace(/\W+/g, '-');
  useEffect(() => { if (open) menu.current?.scrollIntoView({ block: 'nearest' }); }, [open]);
  const choose = i => { setActive(null); if (options[i]) onPick(options[i].v); };
  const keys = e => {
    const to = { ArrowDown: open ? Math.min(last, active + 1) : Math.max(0, cur), ArrowUp: open ? Math.max(0, active - 1) : Math.max(0, cur), Home: open ? 0 : undefined, End: open ? last : undefined }[e.key];
    if (to !== undefined) { e.preventDefault(); setActive(to); }
    else if (open && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(active); }
    else if (open && e.key === 'Escape') { e.preventDefault(); setActive(null); }
  };
  return html`<div style=${'position:relative;min-width:0;' + style}>
    <button type="button" class="in sel" role="combobox" aria-haspopup="listbox" aria-expanded=${String(open)} aria-controls=${id} aria-label=${label + (cur < 0 ? '' : ': ' + options[cur].text)} aria-activedescendant=${open ? id + active : undefined}
      onClick=${e => { e.currentTarget.focus(); setActive(open ? null : Math.max(0, cur)); }} onKeyDown=${keys} onBlur=${() => setActive(null)}>
      <span style=${'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;color:' + (cur < 0 ? '#5c5c66' : '#111116')}>${cur < 0 ? empty : options[cur].text}</span>
      <${Icon} size="12" box="12" width="1.75" color="#5c5c66" d="M2.500 4.500L6 8l3.500-3.500" /></button>
    ${open && html`<div role="listbox" id=${id} ref=${menu} aria-label=${label} class="menu" onMouseDown=${e => e.preventDefault()}>
      ${options.map((o, i) => html`<div role="option" id=${id + i} key=${o.v} aria-selected=${String(i === cur)} onClick=${() => choose(i)} onMouseEnter=${() => setActive(i)} style=${'background:' + (active === i ? '#eef1ff' : 'transparent')}><span style="flex:1">${o.text}</span><span style=${'display:flex;opacity:' + (i === cur ? 1 : 0)}><${Icon} size="14" color="#2340e0" d=${TICK} /></span></div>`)}
      ${!options.length && html`<div style="cursor:default" class="muted">No parameters yet</div>`}
    </div>`}
  </div>`;
}

// ---- Traffic of one layer: the same editor in the form, on the experiment page and on the layers page

const COLORS = [['#2340e0', '#fff'], ['#ffb27a', '#111116'], ['#0b5a4e', '#fff'], ['#d9c8ff', '#111116'], ['#7a1f4b', '#fff']];

// draft: the experiment being created, { name, val }. Its row has the id "new"
function splitOf(running, edit, draft) {
  const rows = running.map(t => ({ id: t.id, name: t.name, share: t.share, val: edit[t.id] ?? String(t.share) }));
  if (draft) rows.push({ id: 'new', name: draft.name.trim() || 'This experiment', val: draft.val });
  for (const r of rows) { r.n = num(r.val); r.changed = r.id !== 'new' && r.n !== r.share; }
  const sum = total(rows.map(r => r.n)), invalid = rows.some(r => isNaN(r.n)), over = sum > 100.001;
  return { rows, sum, invalid, over, bad: invalid || over, dirty: rows.some(r => r.changed), shares: Object.fromEntries(rows.filter(r => r.id !== 'new').map(r => [r.id, r.n])) };
}

function SplitEditor({ split, open, setOpen, setEdit, draft, setDraft, save, busy }) {
  const { rows, sum, invalid, over, bad, dirty } = split;
  const live = rows.filter(r => r.id !== 'new'), scale = Math.max(100, sum);
  const segs = rows.map((r, i) => ({ ...r, c: COLORS[i % 5] })).filter(r => r.n > 0)
    .map(r => ({ w: r.n / scale * 100, bg: r.c[0], fg: r.c[1], label: r.n / scale >= 0.12 ? r.name + ' ' + pct(r.n) : '', line: '2px solid #fff' }));
  if (sum < 100) segs.push({ w: 100 - sum, bg: '#e9e9ec', fg: '#4a4a54', label: sum <= 80 ? 'Not in any experiment ' + pct(100 - sum) : '', line: '0' });
  const msg = invalid ? 'Each share must be a number from 0 to 100.'
    : over ? 'That is ' + pct(sum - 100) + ' too much. ' + (open ? 'Lower one of the experiments.' : 'Lower this experiment, or edit the running ones to make room.')
    : open && dirty && !draft ? 'Not saved yet.' : '';
  const set = (id, v) => (id === 'new' ? setDraft(v) : setEdit(e => ({ ...e, [id]: v })));
  const evenly = () => even(rows.length).forEach((w, i) => set(rows[i].id, w));
  return html`
    <div style="display:flex;height:72px;border-radius:6px;overflow:hidden;background:#e9e9ec" role="img" aria-label=${rows.map(r => r.name + ' ' + r.val + '%').join(', ') || 'No running experiments'}>
      ${segs.map(g => html`<div style=${`width:${g.w}%;background:${g.bg};color:${g.fg};padding:12px 14px;box-sizing:border-box;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:600;border-right:${g.line}`}>${g.label}</div>`)}</div>
    ${open && html`<div class="warn"><b>${live.length > 1 ? 'You are changing running experiments: ' : 'You are changing a running experiment: '}${live.map(t => t.name).join(', ')}.</b>
      <ul style="margin:6px 0 0;padding-left:20px"><li>Anyone already in an experiment keeps that experiment and variant.</li><li>The new split starts when you press ${draft ? 'Start experiment' : 'Save split'} and only affects users who are not in an experiment yet.</li><li>An experiment with a lower share takes longer to collect users. At 0% nobody else enters it.</li></ul></div>`}
    <div>
      ${rows.map((r, i) => html`<div key=${r.id} style="display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:8px 0;border-bottom:1px solid #e2e2e6">
        <span class="sw" style=${'background:' + COLORS[i % 5][0]} aria-hidden="true"></span>
        <span style="flex:1 1 150px;overflow-wrap:anywhere">${r.name}</span>
        <span class="muted" style="font-size:14px">${r.id === 'new' ? 'new' : r.changed ? 'now ' + pct(r.share) : ''}</span>
        ${open || r.id === 'new'
          ? html`<span style="display:flex;align-items:center;gap:6px"><input class="in num" inputmode="decimal" aria-label=${`Share of users for ${r.name}, percent`} value=${r.val} onInput=${e => set(r.id, e.target.value)} /> %</span>`
          : html`<span style="line-height:44px;font-variant-numeric:tabular-nums">${pct(r.share)}</span>`}
      </div>`)}
      <div style="display:flex;align-items:center;gap:12px;padding:14px 0"><span class="sw" style="background:#d3d3d9" aria-hidden="true"></span><span style="flex:1">Not in any experiment</span><span style="font-variant-numeric:tabular-nums">${pct(Math.max(0, 100 - sum))}</span></div>
    </div>
    <div class="row">
      ${open && rows.length > 1 && html`<button class="b" onClick=${evenly}>Split evenly</button>`}
      ${!open && live.length > 0 && html`<button class="b" onClick=${() => setOpen(true)}>${draft ? 'Edit running experiments' : 'Edit split'}</button>`}
      ${open && !draft && html`<button class="b p" disabled=${bad || !dirty || busy} onClick=${save}>Save split</button>`}
      ${open && html`<button class="b" onClick=${() => { setEdit({}); setOpen(false); }}>Cancel edit</button>`}
      <span aria-live="polite" style=${'flex:1 1 260px;font-size:15px;color:' + (bad ? '#a3260b' : '#5c5c66')}>${msg}</span>
    </div>`;
}

// The editor for experiments that already run, with its own state
function LayerTraffic({ layer, reload }) {
  const [edit, setEdit] = useState({}), [open, setOpen] = useState(false), [busy, act] = useAction();
  const split = splitOf(layer.running, edit);
  const save = () => act(async () => {
    await api('POST', `layers/${layer.id}/split`, { shares: split.shares });
    setEdit({}); setOpen(false); toast('Traffic split saved'); reload();
  });
  return html`<${SplitEditor} ...${{ split, open, setOpen, setEdit, save, busy }} />`;
}

function AddLayer({ layers, onAdd }) {
  const [name, setName] = useState(''), [busy, act] = useAction(), title = name.trim();
  const add = () => act(async () => { const { id } = await api('POST', 'layers', { name: title }); setName(''); await onAdd(id); });
  return html`<input class="in" style="flex:0 1 220px" aria-label="New layer name" placeholder="New layer name" value=${name} onInput=${e => setName(e.target.value)} />
    <button class="b" disabled=${busy || !title || layers.some(l => l.name.toLowerCase() === title.toLowerCase())} onClick=${add}>Add layer</button>`;
}

// ---- List of experiments

const LOOK = { running: ['#e3e8ff', '#1a2fb5', 'Running', '#2340e0'], draft: ['#fff0e4', '#7d3a08', 'Draft', '#f08a3c'], finished: ['#ededf0', '#4a4a54', 'Finished', '#8b8b96'] };
const SHADES = ['#111116', '#8a93d8', '#c9cdec', '#5c5c66', '#dcdce2'];
const FILTERS = { q: '', status: 'all', layer: 'all', sort: 'status', dir: 1, page: 0 };

function SortHead({ f, set, k, width, right, children }) {
  const on = f.sort === k, first = ['share', 'variants', 'users'].includes(k) ? -1 : 1;
  const [d, color] = !on ? ['M2.500 4L5 1.500L7.500 4M2.500 8L5 10.500L7.500 8', '#8b8b96'] : f.dir > 0 ? ['M2 5L5 2L8 5M5 2V10.500', '#2340e0'] : ['M2 7.500L5 10.500L8 7.500M5 10.500V2', '#2340e0'];
  return html`<th scope="col" class=${right && 'right'} style=${`width:${width}%;text-align:left`} aria-sort=${on ? (f.dir > 0 ? 'ascending' : 'descending') : 'none'}>
    <button class="srt" onClick=${() => set({ sort: k, dir: on ? -f.dir : first })}>${children}<${Icon} size="12" box="12" width="1.75" color=${color} d=${d} /></button></th>`;
}

function TestRow({ t }) {
  const [bg, fg, status, dot] = LOOK[t.status], look = layerLook(t.layer, t.oldLayer), draft = t.status === 'draft';
  const check = draft ? {} : srm(t.variants.map(v => v.w), t.counts);
  return html`<tr>
    <th scope="row" style="text-align:left"><button class="lnk" onClick=${() => go((draft ? 'draft/' : 'experiment/') + t.uid)}>${t.name}</button>
      <div style="display:flex;align-items:center;gap:6px;margin-top:2px"><span class="mono muted" style="font-size:13px;white-space:nowrap">${t.uid}</span><${CopyId} uid=${t.uid} name=${t.name} /></div></th>
    <td><span class="tag" style=${`background:${look.bg};color:${look.fg};border:${look.border}`}>${t.layerName}</span></td>
    <td><span style=${`display:inline-flex;align-items:center;gap:7px;padding:3px 10px 3px 9px;border-radius:99px;font-size:14px;font-weight:600;background:${bg};color:${fg}`}><span style=${`width:7px;height:7px;border-radius:50%;background:${dot}`} aria-hidden="true"></span>${status}</span></td>
    <td><div style="display:flex;align-items:center;gap:10px;font-variant-numeric:tabular-nums">${t.status === 'finished' ? '–' : html`<span style="width:72px;height:8px;border-radius:4px;background:#e4e4e9;overflow:hidden" aria-hidden="true"><span style=${`display:block;height:8px;background:#2340e0;width:${t.share}%`}></span></span><span>${pct(t.share)}</span>`}</div></td>
    <td><div style="display:flex;width:104px;height:8px;gap:2px;border-radius:4px;overflow:hidden;margin-bottom:5px" aria-hidden="true">${t.variants.map((v, i) => html`<span style=${`width:${v.w}%;background:${SHADES[i % 5]}`}></span>`)}</div><span style="font-size:14px;font-variant-numeric:tabular-nums">${t.variants.map(v => +v.w.toFixed(2)).join(' / ')}</span></td>
    <td class="right" style="font-variant-numeric:tabular-nums"><div style="font-weight:600">${draft ? '–' : fmt(t.users)}</div>${!draft && html`<div style="font-size:14px;color:#4a4a54">${t.counts.map(fmt).join(' / ')}</div>`}
      ${check.state === 'ok' && html`<span title=${check.text} class="muted" style="font-size:13px">SRM ok</span>`}
      ${check.state === 'bad' && html`<span title=${check.text} style="display:inline-block;margin-top:3px;padding:1px 8px;border-radius:4px;background:#a3260b;color:#fff;font-size:13px;font-weight:600">SRM failed</span>`}</td>
  </tr>`;
}

function Pages({ data, set }) {
  const last = Math.ceil(data.total / data.size) - 1, page = data.page, from = page * data.size;
  // First, last and the pages around the current one; a gap of one page is shown as that page
  const near = Array.from({ length: last + 1 }, (_, i) => i).filter(i => i === 0 || i === last || Math.abs(i - page) <= 1 || (i === 1 && page === 3) || (i === last - 1 && page === last - 3));
  const open = p => { set({ page: p }); scrollTo(0, 0); };
  return html`<nav aria-label="Pages" class="row" style="justify-content:space-between;margin-top:16px"><span aria-live="polite" class="muted" style="font-size:15px">${from + 1} to ${from + data.rows.length} of ${data.total} experiments</span>
    <div class="row" style="gap:6px"><button class="b" disabled=${page === 0} onClick=${() => open(page - 1)}>Previous</button>
      ${near.map((i, k) => html`${k > 0 && i - near[k - 1] > 1 && html`<span aria-hidden="true" class="muted" style="min-width:24px;text-align:center">…</span>`}<button class="b pg" key=${i} aria-label=${'Page ' + (i + 1)} aria-current=${i === page ? 'page' : 'false'} onClick=${() => open(i)}>${i + 1}</button>`)}
      <button class="b" disabled=${page === last} onClick=${() => open(page + 1)}>Next</button></div></nav>`;
}

function Tests({ f, setF }) {
  const [data, reload, error] = useLoad(() => api('GET', 'tests?' + new URLSearchParams(f)), Object.values(f));
  const [layers] = useLoad(() => api('GET', 'layers'), []);
  const set = p => setF(x => ({ ...x, page: 0, ...p }));
  if (!data) return error ? html`<${Problem} error=${error} retry=${reload} />` : null;
  const none = !data.tabs.all && !f.q && f.layer === 'all';
  const head = (k, width, text, right) => html`<${SortHead} ...${{ f, set, k, width, right }}>${text}<//>`;
  return html`
    <div class="row" style="justify-content:space-between;gap:16px;margin-bottom:28px"><h1>Experiments</h1><button class="b p" onClick=${() => go('new')}>New experiment</button></div>
    ${none ? html`<div class="box" style="padding:48px 24px;text-align:center"><p>No experiments yet. Create the first one.</p></div>` : html`
    <div class="row" style="gap:12px;margin-bottom:16px">
      <div style="position:relative;flex:1 1 260px;max-width:380px"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="#5c5c66" stroke-width="1.75" stroke-linecap="round" style="position:absolute;left:14px;top:13px"><circle cx="8" cy="8" r="5.25"></circle><path d="M12 12l3.5 3.5"></path></svg>
        <input class="in" type="search" style="width:100%;padding-left:42px" aria-label="Search experiments" placeholder="Search by name or ID" value=${f.q} onInput=${e => set({ q: e.target.value })} /></div>
      <div class="seg" role="group" aria-label="Status">${[['all', 'All'], ['running', 'Running'], ['draft', 'Drafts'], ['finished', 'Finished']].map(([k, label]) => html`<button aria-pressed=${String(f.status === k)} onClick=${() => set({ status: k })}>${label} <span style="font-weight:400">${data.tabs[k]}</span></button>`)}</div>
      <${Dropdown} label="Layer" style="flex:0 0 170px" value=${f.layer} options=${[{ v: 'all', text: 'All layers' }, ...(layers ?? []).map(l => ({ v: String(l.id), text: l.name }))]} onPick=${layer => set({ layer })} />
    </div>
    ${data.rows.length ? html`<div class="box"><table class="t"><thead><tr>${head('name', 27, 'Experiment')}${head('layer', 11, 'Layer')}${head('status', 13, 'Status')}${head('share', 16, 'Share of users')}${head('variants', 14, 'Variants')}${head('users', 19, 'Users', true)}</tr></thead>
      <tbody>${data.rows.map(t => html`<${TestRow} key=${t.uid} t=${t} />`)}</tbody></table></div>`
      : html`<div class="box" style="padding:48px 24px;text-align:center"><p style="margin-bottom:16px">No experiments match these filters.</p><button class="b" onClick=${() => setF(FILTERS)}>Reset filters</button></div>`}
    ${data.total > data.size && html`<${Pages} data=${data} set=${set} />`}`}`;
}

// Only for drafts and finished experiments, a running one has to be stopped first
function DeleteExperiment({ t }) {
  const [asking, setAsking] = useState(false), [busy, act] = useAction(), draft = t.status === 'draft', what = draft ? 'draft' : 'experiment';
  const del = () => act(async () => { await api('DELETE', 'tests/' + t.uid); toast(draft ? 'Draft deleted' : 'Experiment deleted'); go(''); });
  return asking ? html`<div class="row" style="gap:10px;max-width:460px"><span style="flex:1 1 100%">Delete this ${what} for good?${t.users > 0 && ' The record of who got which variant is deleted too. Rows you have already copied to your database stay there.'}</span><button class="b p" disabled=${busy} onClick=${del}>${busy ? 'Deleting…' : 'Yes, delete'}</button><button class="b" disabled=${busy} onClick=${() => setAsking(false)}>Keep it</button></div>`
    : html`<button class="b" onClick=${() => setAsking(true)}>Delete ${what}</button>`;
}

// ---- New experiment and draft

const HINTS = { geo: ['DE', 'DE, FR'], platform: ['ios', 'ios, android'], is_bot: ['0', '0'], app_version: ['4.2', '4.2'] };

function TestForm({ uid }) {
  const [data, reload, error] = useLoad(async () => {
    const [layers, params, old] = await Promise.all([api('GET', 'layers'), api('GET', 'params'), uid && api('GET', 'tests/' + uid)]);
    return { layers, params, old };
  }, [uid]);
  if (!data) return error ? html`<${Problem} error=${error} retry=${reload} />` : null;
  if (data.old && data.old.status !== 'draft') { go('experiment/' + uid); return null; }
  return html`<${FormBody} key=${uid} ...${data} />`;
}

function FormBody({ layers: loaded, params, old }) {
  const [layers, setLayers] = useState(loaded);
  const [f, setF] = useState(() => old
    ? { uid: old.uid, name: old.name, layer: old.layer, share: String(old.share), variants: old.variants.map(v => ({ name: v.name, w: String(v.w) })), conds: old.conds }
    : { uid: newUid(), name: '', layer: 0, share: String(layerFree(loaded[0])), variants: [{ name: 'A', w: '50' }, { name: 'B', w: '50' }], conds: [] });
  const [edit, setEdit] = useState({}), [open, setOpen] = useState(false), [busy, act] = useAction();
  const up = p => setF(x => ({ ...x, ...p }));
  const item = (list, i, p) => up({ [list]: f[list].map((x, j) => (j === i ? { ...x, ...p } : x)) });

  const layer = layers.find(l => l.id === f.layer), split = splitOf(layer.running, edit, { name: f.name, val: f.share });
  const pickLayer = (id, list = layers) => { setEdit({}); setOpen(false); up({ layer: id, share: String(layerFree(list.find(l => l.id === id))) }); };
  const addLayer = async id => { const list = await api('GET', 'layers'); setLayers(list); pickLayer(id, list); };

  const ws = f.variants.map(v => num(v.w)), sum = total(ws), sumOk = Math.abs(sum - 100) < 0.01, names = f.variants.map(v => v.name.trim());
  // An even split stays even when a variant is added or removed; a hand-made one is left alone
  const wasEven = String(even(names.length)) === String(f.variants.map(v => v.w));
  const setVariants = (list, force) => { const w = even(list.length); up({ variants: wasEven || force ? list.map((v, i) => ({ ...v, w: w[i] })) : list }); };
  const addVariant = () => { let n = 0; while (names.includes(letter(n))) n++; setVariants([...f.variants, { name: letter(n), w: '0' }]); };

  const own = num(f.share);
  const problem = !f.name.trim() ? 'Give the experiment a name.'
    : names.some(n => !n) ? 'Every variant needs a name.' : new Set(names).size < names.length ? 'Variant names must differ.'
    : ws.some(w => !(w > 0)) ? 'Every variant needs a share above 0%.' : !sumOk ? 'Variant shares must add up to 100%.'
    : split.invalid ? 'Fix the traffic split: each share must be a number from 0 to 100.' : split.over ? 'Fix the traffic split: it is ' + pct(split.sum - 100) + ' too much.'
    : own === 0 ? (layerFree(layer) > 0 ? 'Give this experiment some traffic.' : 'This layer has no free traffic. Edit its running experiments to make room.')
    : f.conds.some(c => !c.p || !c.v.trim()) ? 'Choose a parameter and a value in every condition, or remove it.' : '';
  const save = start => act(async () => {
    await api('POST', 'tests', { ...f, share: own || 0, variants: f.variants.map((v, i) => ({ name: v.name, w: ws[i] || 0 })), shares: split.shares, start });
    toast(start ? 'Experiment started' : 'Draft saved');
    go(start ? 'experiment/' + f.uid : '');
  });

  return html`<${Back} /><div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:28px"><h1>${old ? 'Draft: ' + old.name : 'New experiment'}</h1>${old && html`<${DeleteExperiment} t=${old} />`}</div>
    <${Section} title="Name" hint="How you tell this experiment from the others."><input class="in" style="width:100%;max-width:420px" maxlength="200" aria-label="Experiment name" placeholder="New checkout button" value=${f.name} onInput=${e => up({ name: e.target.value })} /><//>
    <${Section} title="ID" hint="Created for you and never changes. Your developer puts this line where users should enter the experiment. Anyone who never gets there is not split."><${CodeLine} uid=${f.uid} name=${f.name} /><//>
    <${Section} title="Variants" hint="Any number, any shares. They lock when the experiment starts.">
      ${f.variants.map((v, i) => html`<div key=${i} style="display:flex;align-items:center;gap:10px"><input class="in" style="flex:1 1 120px;max-width:300px" aria-label="Variant name" value=${v.name} onInput=${e => item('variants', i, { name: e.target.value })} /><input class="in num" inputmode="decimal" aria-label="Variant share, percent" value=${v.w} onInput=${e => item('variants', i, { w: e.target.value })} /> %
        <button class="b" disabled=${f.variants.length <= 2} onClick=${() => setVariants(f.variants.filter((_, j) => j !== i))}>Remove</button></div>`)}
      <div class="row"><button class="b" onClick=${addVariant}>Add variant</button><button class="b" onClick=${() => setVariants(f.variants, true)}>Split evenly</button><span aria-live="polite" style=${'font-size:15px;color:' + (sumOk ? '#5c5c66' : '#a3260b')}>Total ${pct(sum)}${sumOk ? '' : ', needs to be 100%'}</span></div>
    <//>
    <${Section} title="Layer" hint="Experiments in the same layer never share users. Experiments in different layers can overlap. No layer works like a layer too: experiments in it do not share users.">
      <div class="row" style="gap:10px">${layers.map(l => html`<button class="b" key=${l.id} aria-pressed=${String(l.id === f.layer)} onClick=${() => pickLayer(l.id)}>${l.name}</button>`)}</div>
      <div class="row" style="gap:10px"><${AddLayer} layers=${layers} onAdd=${addLayer} /></div>
    <//>
    <${Section} title="Traffic" hint="How users of this layer are shared out between its experiments. Anyone already in a running experiment stays there."><${SplitEditor} ...${{ split, open, setOpen, setEdit }} draft=${true} setDraft=${share => up({ share })} /><//>
    <${Section} title="Conditions" hint="Optional. A user has to match all of them. The list has every custom parameter your code already sends, new ones appear by themselves.">
      ${f.conds.map((c, i) => html`<div class="row" key=${i} style="gap:10px">
        <${Dropdown} label=${'Parameter ' + (i + 1)} style="flex:1 1 170px;max-width:220px" empty="Choose parameter" value=${c.p} options=${[...new Set([...params, c.p])].filter(Boolean).map(p => ({ v: p, text: p }))} onPick=${p => item('conds', i, { p })} />
        <${Dropdown} label=${'Operator ' + (i + 1)} style="flex:0 0 140px" value=${c.op} options=${[{ v: '=', text: 'is' }, { v: '!=', text: 'is not' }, { v: 'in', text: 'is one of' }]} onPick=${op => item('conds', i, { op })} />
        <input class="in mono" style="flex:1 1 130px;max-width:240px" aria-label="Value" placeholder=${HINTS[c.p]?.[c.op === 'in' ? 1 : 0] ?? 'Value'} value=${c.v} onInput=${e => item('conds', i, { v: e.target.value })} />
        <button class="b" onClick=${() => up({ conds: f.conds.filter((_, j) => j !== i) })}>Remove</button></div>`)}
      ${f.conds.length > 0 && !params.length && html`<p class="muted" style="font-size:15px">No parameters yet. Pass them in <code class="mono">experiment.setup</code>, open your site once and reload this page.</p>`}
      <div><button class="b" onClick=${() => up({ conds: [...f.conds, { p: '', op: '=', v: '' }] })}>Add condition</button></div>
    <//>
    <div class="row" style="padding:16px 0;border-top:1px solid #111116;position:sticky;bottom:0;background:#fff"><button class="b p" disabled=${!!problem || busy} onClick=${() => save(true)}>Start experiment</button><button class="b" disabled=${!f.name.trim() || busy} onClick=${() => save(false)}>Save draft</button><button class="b" onClick=${() => go('')}>Cancel</button><span aria-live="polite" style="flex:1 1 260px;font-size:15px;color:#a3260b">${problem}</span></div>`;
}

// ---- Page of a running or finished experiment

const OP_TEXT = { '=': ' is ', '!=': ' is not ', in: ' is one of ' };

// Users who see a chosen variant, to check a running experiment by eye
function Testers({ t, reload }) {
  const [user, setUser] = useState(''), [variant, setVariant] = useState(0), [busy, act] = useAction();
  const save = (id, variant, note) => act(async () => { await api('POST', `tests/${t.uid}/testers`, { user: id, variant }); if (id === user.trim()) setUser(''); toast(note); reload(); });
  const put = (user, i) => save(user, i, 'Now in ' + t.variants[i].name + '. Reload your page');
  const add = e => { e.preventDefault(); put(user.trim(), variant); };
  return html`${t.testers.map(u => html`<div key=${u.user} class="row" style="padding-bottom:14px;border-bottom:1px solid #e2e2e6">
      <div style="flex:1 1 200px;min-width:0"><span class="mono" style="overflow-wrap:anywhere">${u.user}</span>${u.written !== null && html`<p class="muted" style="font-size:14px">Entered the experiment before you added it here, so your data already has it in ${t.variants[u.written].name}. Leave it out of the analysis.</p>`}</div>
      <div class="seg" role="group" aria-label=${'Variant of ' + u.user}>${t.variants.map((v, i) => html`<button disabled=${busy} aria-pressed=${String(i === u.variant)} onClick=${() => i !== u.variant && put(u.user, i)}>${v.name}</button>`)}</div>
      <button class="b" aria-label=${'Remove ' + u.user} disabled=${busy} onClick=${() => save(u.user, null, 'User removed')}>Remove</button></div>`)}
    <form class="row" style="gap:10px" onSubmit=${add}><input class="in mono" style="flex:1 1 220px;max-width:380px" maxlength="200" aria-label="User ID" placeholder="User ID" value=${user} onInput=${e => setUser(e.target.value)} />
      <${Dropdown} label="Variant" style="flex:0 1 140px" value=${variant} options=${t.variants.map((v, i) => ({ v: i, text: v.name }))} onPick=${setVariant} />
      <button class="b" disabled=${busy || !user.trim()}>Add user</button></form>
    <p class="muted" style="font-size:15px">To find your ID on a site with splitter.js, run <code class="mono">await experiment.id()</code> in the browser console.</p>`;
}

function TestPage({ uid }) {
  const [data, reload, error] = useLoad(async () => { const [t, layers] = await Promise.all([api('GET', 'tests/' + uid), api('GET', 'layers')]); return { t, layers }; }, [uid]);
  const [asking, setAsking] = useState(false), [busy, act] = useAction();
  if (!data) return error ? html`<${Problem} error=${error} retry=${reload} />` : null;
  const { t, layers } = data, run = t.status === 'running';
  if (t.status === 'draft') { go('draft/' + uid); return null; }
  const noLayer = t.layer === 0 && !t.oldLayer, max = Math.max(1, ...t.days.map(d => d.n)), check = srm(t.variants.map(v => v.w), t.counts);
  const stop = () => act(async () => { await api('POST', `tests/${uid}/stop`, {}); setAsking(false); toast('Experiment stopped'); reload(); });
  return html`<${Back} />
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:16px;margin-bottom:32px">
      <div><h1>${t.name}</h1><p class="muted" style="margin-top:8px">${run ? 'Running since ' + date(t.startedAt) : `Ran ${date(t.startedAt)} to ${date(t.endedAt)}`}${noLayer ? ', no layer' : ', layer ' + t.layerName}</p><div style="display:flex;align-items:center;gap:6px;margin-top:4px"><span class="mono muted" style="font-size:14px">${t.uid}</span><${CopyId} uid=${t.uid} name=${t.name} /></div></div>
      ${run && !asking && html`<button class="b" onClick=${() => setAsking(true)}>Stop experiment</button>`}
      ${run && asking && html`<div class="row" style="gap:10px;max-width:460px"><span style="flex:1 1 100%">Stop for good? Its users become free for other experiments in ${noLayer ? '"No layer".' : 'this layer.'}</span><button class="b p" disabled=${busy} onClick=${stop}>Yes, stop it</button><button class="b" onClick=${() => setAsking(false)}>Keep running</button></div>`}
      ${!run && html`<${DeleteExperiment} t=${t} />`}
    </div>
    <${Section} title=${fmt(t.users) + (t.users === 1 ? ' user' : ' users')} hint="How many users entered the experiment each day, up to the last 14 days. Whoever is in keeps the same variant until the experiment stops.">
      ${t.users ? html`<div style="display:flex;align-items:flex-end;gap:6px;overflow-x:auto">${t.days.map(d => html`<div key=${d.day} style="flex:1 0 46px;max-width:88px;text-align:center;font-size:13px;white-space:nowrap;font-variant-numeric:tabular-nums"><div>${fmt(d.n)}</div><div style=${`height:${Math.round(d.n / max * 150)}px;background:#2340e0;border-radius:3px 3px 0 0`}></div><div class="muted" style="border-top:1px solid #111116;padding-top:4px">${date(d.day + 'T12:00')}</div></div>`)}</div>` : html`<p>Nobody has entered this experiment yet.</p>`}
    <//>
    ${run && html`<${Section} title="Traffic" hint="How users of this layer are shared out between its experiments. A change only affects users who are not in an experiment yet."><${LayerTraffic} layer=${layers.find(l => l.id === t.layer)} reload=${reload} /><//>`}
    ${run && html`<${Section} title="See a variant yourself" hint="Add your own user ID and choose what it sees. Conditions and traffic do not matter, and these users are not counted or written to your data."><${Testers} t=${t} reload=${reload} /><//>`}
    <${Section} title="Variants" hint=${run ? 'Locked while the experiment runs. Changing them now would make the result impossible to compare.' : 'Final split.'}>
      <div class="box"><table class="t" style="min-width:440px"><thead><tr><th scope="col" style="width:37%;text-align:left">Variant</th>${['Planned', 'Actual', 'Users'].map(h => html`<th scope="col" class="right" style="width:21%">${h}</th>`)}</tr></thead>
        <tbody>${t.variants.map((v, i) => html`<tr><th scope="row" style="text-align:left;overflow-wrap:anywhere">${v.name}</th><td class="right">${pct(v.w)}</td><td class="right">${t.users ? (t.counts[i] / t.users * 100).toFixed(1) + '%' : '–'}</td><td class="right">${fmt(t.counts[i])}</td></tr>`)}</tbody></table></div>
      ${check.state === 'ok' && html`<p><b>SRM check passed</b>, ${check.text}. The actual split matches the planned one.</p>`}
      ${check.state === 'bad' && html`<p class="bad"><b>SRM check failed</b>, ${check.text}. The actual split is too far from the planned one to be chance. Find the cause before you trust the results of this experiment.</p>`}
      ${check.state === 'wait' && html`<p class="muted">The SRM check starts when there are enough users.</p>`}
    <//>
    <${Section} title="Conditions" hint="Who can enter the experiment.">${t.conds.length ? t.conds.map(c => html`<p class="mono">${c.p + OP_TEXT[c.op] + c.v}</p>`) : html`<p>Everyone who reaches the experiment.</p>`}<//>
    <${Section} title="ID" hint="The line your developer puts where users should enter the experiment."><${CodeLine} uid=${t.uid} name=${t.name} /><//>`;
}

// ---- Layers

function DeleteLayer({ layer, reload }) {
  const [asking, setAsking] = useState(false), [busy, act] = useAction(), n = layer.drafts;
  if (layer.id === 0) return null;
  const del = () => act(async () => { await api('DELETE', 'layers/' + layer.id); toast('Layer deleted'); reload(); });
  return html`<div style="margin-top:12px">${layer.running.length ? html`<button class="b" disabled>Delete layer</button><p class="muted" style="margin-top:8px;font-size:15px">Stop its running experiments to delete it.</p>`
    : !asking ? html`<button class="b" onClick=${() => setAsking(true)}>Delete layer</button>`
    : html`<p style="margin-bottom:10px;max-width:44ch">Delete this layer?${n ? ` ${n} ${n > 1 ? 'drafts' : 'draft'} will move to "No layer".` : ''}</p><div class="row" style="gap:10px"><button class="b p" disabled=${busy} onClick=${del}>Yes, delete</button><button class="b" onClick=${() => setAsking(false)}>Keep it</button></div>`}</div>`;
}

function Layers() {
  const [layers, reload, error] = useLoad(() => api('GET', 'layers'), []);
  if (!layers) return error ? html`<${Problem} error=${error} retry=${reload} />` : null;
  return html`<h1>Layers</h1><p class="muted" style="margin:10px 0 28px;max-width:64ch">Experiments in the same layer never share users. Experiments in different layers can overlap. A new split only affects users who are not in an experiment yet.</p>
    ${layers.map(l => { const n = l.running.length; return html`<${Section} key=${l.id} title=${html`<span aria-hidden="true" style=${'display:inline-block;width:14px;height:14px;border-radius:4px;margin-right:9px;background:' + layerLook(l.id).dot}></span>${l.name}`}
      hint=${(l.id === 0 ? 'For experiments you did not put in a layer. ' : '') + (n ? n + (n === 1 ? ' running experiment.' : ' running experiments.') : 'No running experiments.')} side=${html`<${DeleteLayer} layer=${l} reload=${reload} />`}><${LayerTraffic} layer=${l} reload=${reload} /><//>`; })}
    <div class="row" style="gap:10px;padding-top:24px;border-top:1px solid #111116"><${AddLayer} layers=${layers} onAdd=${reload} /></div>`;
}

// ---- Shell

function Login({ onDone }) {
  const [password, setPassword] = useState(''), [error, setError] = useState('');
  const submit = async e => {
    e.preventDefault();
    try { await api('POST', 'login', { password }); onDone(); } catch (x) { setError(x.message); }
  };
  return html`<form onSubmit=${submit} style="max-width:360px;margin:8vh auto 0;display:flex;flex-direction:column;gap:14px"><h1>Sign in</h1>
    <label for="password">Password</label><input id="password" class="in" type="password" autocomplete="current-password" autofocus value=${password} onInput=${e => setPassword(e.target.value)} />
    <button class="b p" disabled=${!password}>Sign in</button><p role="alert" style="color:#a3260b;font-size:15px">${error}</p></form>`;
}

function App() {
  const [path, setPath] = useState(location.hash.slice(2)), [locked, setLocked] = useState(false), [note, setNote] = useState(null), [f, setF] = useState(FILTERS), timer = useRef();
  askLogin = () => setLocked(true);
  toast = (text, bad = false) => { clearTimeout(timer.current); setNote({ text, bad }); timer.current = setTimeout(() => setNote(null), bad ? 6000 : 3000); };
  useEffect(() => { const on = () => { setPath(location.hash.slice(2)); scrollTo(0, 0); }; addEventListener('hashchange', on); return () => removeEventListener('hashchange', on); }, []);
  const [view, uid] = path.split('/');
  const page = locked ? html`<${Login} onDone=${() => setLocked(false)} />` : view === 'layers' ? html`<${Layers} />` : view === 'new' ? html`<${TestForm} key="new" />`
    : view === 'draft' ? html`<${TestForm} key=${uid} uid=${uid} />` : view === 'experiment' ? html`<${TestPage} key=${uid} uid=${uid} />` : html`<${Tests} f=${f} setF=${setF} />`;
  const signOut = () => api('POST', 'logout', {}).then(() => setLocked(true), e => toast(e.message, true));
  const nav = (to, label, on) => html`<button class="nav" aria-current=${on ? 'page' : 'false'} onClick=${() => go(to)}>${label}</button>`;
  return html`<div class="page">
    <header style="border-bottom:1px solid #cfcfd6"><nav aria-label="Main" style="max-width:1160px;margin:0 auto;padding:0 24px;display:flex;flex-wrap:wrap;align-items:center;gap:0 28px;min-height:56px">
      <button title="All experiments" style="display:flex;align-items:center;gap:10px;min-height:44px;padding:0;margin-right:12px;border:0;background:none;font:700 16px Onest,system-ui,sans-serif;color:#111116;white-space:nowrap;cursor:pointer" onClick=${() => go('')}><img src="logo.png" alt="" width="32" height="32" style="display:block;border-radius:50%" />AB-Labz Splitter</button>
      ${!locked && html`${nav('', 'Experiments', view !== 'layers')}${nav('layers', 'Layers', view === 'layers')}<button class="nav" style="margin-left:auto;font-weight:400;font-size:15px" onClick=${signOut}>Sign out</button>`}</nav></header>
    <main style="flex:1 0 auto;width:100%;box-sizing:border-box;max-width:1208px;margin:0 auto;padding:40px 24px 72px">${page}</main>
    <footer style="border-top:1px solid #e2e2e6"><div class="row muted" style="max-width:1160px;margin:0 auto;padding:12px 24px;justify-content:space-between;gap:4px 24px;font-size:14px"><span>Open source, MIT License</span><span>Calculate experiment results: <a href="https://ab-labz.com" target="_blank" rel="noopener" style="display:inline-block;padding:10px 0;color:inherit">ab-labz.com</a></span></div></footer>
    <div aria-live="polite" style="position:fixed;top:16px;right:16px;left:16px;display:flex;justify-content:flex-end;pointer-events:none;z-index:10">${note && html`<div style="pointer-events:auto;display:flex;align-items:center;gap:12px;max-width:420px;padding:6px 6px 6px 16px;border-radius:8px;background:#fff;color:#111116;border:1px solid #a9a9b3;box-shadow:0 8px 24px #11111640">
      ${note.bad && html`<svg role="img" aria-label="Error" width="20" height="20" viewBox="0 0 20 20" style="flex:none"><circle cx="10" cy="10" r="9" fill="#a3260b"></circle><path d="M10 5.5v5.5M10 14v.2" stroke="#fff" stroke-width="2" stroke-linecap="round"></path></svg>`}
      <span style="flex:1;font-size:15px;font-weight:600">${note.text}</span><button class="ic" style="width:36px;height:36px;flex:none" aria-label="Close message" onClick=${() => setNote(null)}><${Icon} size="14" box="14" width="1.75" d="M3 3l8 8M11 3l-8 8" /></button></div>`}</div>
  </div>`;
}

render(html`<${App} />`, document.getElementById('app'));
