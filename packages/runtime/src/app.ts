// Entry of the `flowgraph serve` app: any number of graphs, received while running.
import type { SourceGraph } from '@flowgraph/core/browser';
import { Viewer } from './viewer.ts';
import { elkLoader } from './elk.ts';
import { $, clear, h } from './dom.ts';

interface Diag { file: string; line: number; column: number; path: string; severity: string; code: string; message: string }
interface Entry { id: string; title: string; source: string; ok: boolean; errors: number; warnings: number; updated: number }
interface Full extends Entry { graph: SourceGraph | null; report: { errors: Diag[]; warnings: Diag[] } }

const sw = h('select', { id: 'graphs', 'aria-label': 'Graph' });
const status = h('span', { class: 'status', id: 'status', role: 'status' });
const switcher = h('div', { class: 'switcher' }, sw, status);
const app = $('#app');
const report = h('section', { id: 'report', hidden: true, 'aria-live': 'polite' });
const empty = h('div', { id: 'empty' }, 'No graph loaded. Start flowgraph serve with a file or folder, drop a graph file on this page, paste YAML or JSON, or POST it to /api/graphs.');
app.before(report);
document.body.append(h('div', { id: 'drop' }, 'Drop a flowgraph file to show it'));
const viewer = new Viewer(app, { elk: elkLoader(), toolbarStart: switcher });

let current: string | null = null;
let shownUpdated = -1;
let shownGraph = '';

const idFromPath = () => /^\/g\/([^/]+)/.exec(location.pathname)?.[1] ?? null;

async function list(): Promise<Entry[]> {
  const r = await fetch('/api/graphs', { headers: { accept: 'application/json' } });
  const items = (await r.json()) as Entry[];
  clear(sw);
  for (const e of items) sw.append(h('option', { value: e.id, selected: e.id === current }, `${e.title}${e.ok ? '' : ' (errors)'}`));
  return items;
}

function showReport(f: Full) {
  clear(report);
  const ds = [...f.report.errors, ...f.report.warnings];
  report.hidden = f.ok && !f.report.warnings.length;
  if (report.hidden) return;
  report.append(h('h2', {}, f.ok ? `${f.report.warnings.length} warnings` : `${f.report.errors.length} errors${f.graph ? ': showing the last valid version' : ''}`),
    h('ul', {}, ...ds.map(d => h('li', {}, `${d.file}:${d.line}:${d.column} ${d.severity} ${d.code}: ${d.message}${d.path ? ' (' + d.path + ')' : ''}`))));
}

async function open(id: string, keepView = false) {
  const r = await fetch('/api/graphs/' + encodeURIComponent(id), { headers: { accept: 'application/json' } });
  if (!r.ok) { status.textContent = 'Not found: ' + id; return; }
  const f = (await r.json()) as Full;
  current = id;
  showReport(f);
  status.textContent = f.source;
  status.className = 'status' + (f.ok ? '' : ' err');
  if (!f.graph) { if (!keepView) { empty.textContent = 'This graph has errors and no valid version yet.'; app.replaceChildren(empty); } return; }
  const json = JSON.stringify(f.graph);
  if (keepView && (f.updated === shownUpdated || json === shownGraph)) return;
  shownUpdated = f.updated;
  shownGraph = json;
  const sel = viewer.sel;
  await viewer.load(f.graph);
  if (keepView && sel) await viewer.go(sel);
  document.documentElement.dataset.ready = String(f.updated);
}

async function start() {
  const items = await list();
  current = idFromPath() ?? items[0]?.id ?? null;
  if (!current) { app.append(empty); return; }
  if (!idFromPath()) history.replaceState(null, '', '/g/' + encodeURIComponent(current) + location.hash);
  await list();
  await open(current);
}

sw.addEventListener('change', () => { history.pushState(null, '', '/g/' + encodeURIComponent(sw.value)); void open(sw.value); });
addEventListener('popstate', () => { const id = idFromPath(); if (id && id !== current) void open(id); });

// live reload: the server tells the page which graph changed
const es = new EventSource('/api/events');
es.addEventListener('changed', ev => {
  const id = (ev as MessageEvent).data as string;
  void list();
  if (id === current) void open(id, true);
  else if (!current) { current = id; history.replaceState(null, '', '/g/' + encodeURIComponent(id)); void open(id); }
});

async function post(text: string, name: string) {
  const json = /^\s*[{[]/.test(text);
  const r = await fetch('/api/graphs', { method: 'POST', headers: { 'content-type': json ? 'application/json' : 'application/yaml', 'x-flowgraph-name': encodeURIComponent(name) }, body: text });
  const res = (await r.json()) as { id?: string; error?: string };
  if (!res.id) { status.textContent = res.error ?? 'Upload failed'; status.className = 'status err'; return; }
  history.pushState(null, '', '/g/' + encodeURIComponent(res.id));
  await list();
  await open(res.id);
}
addEventListener('dragover', ev => { ev.preventDefault(); document.body.classList.add('dragging'); });
addEventListener('dragleave', ev => { if (!ev.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', ev => {
  ev.preventDefault();
  document.body.classList.remove('dragging');
  const f = ev.dataTransfer?.files[0];
  if (f) void f.text().then(t => post(t, f.name));
});
addEventListener('paste', ev => {
  if ((ev.target as HTMLElement).closest('input,textarea')) return;
  const t = ev.clipboardData?.getData('text/plain');
  if (t && /schema:\s*flowgraph\/v1|"schema"\s*:\s*"flowgraph\/v1"/.test(t)) { ev.preventDefault(); void post(t, 'pasted'); }
});
addEventListener('resize', () => viewer.fit());
addEventListener('hashchange', () => viewer.fromHash());
addEventListener('keydown', ev => { if (ev.key === 'Escape' && viewer.sel && !(document.getElementById('leg') as HTMLDialogElement | null)?.open) viewer.select(null); });
void start();
