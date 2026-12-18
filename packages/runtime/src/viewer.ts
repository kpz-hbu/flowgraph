// Viewer runtime: select, highlight, drawer, search, filters, legend, zoom, deep links. Ported from the reference page.
// Selection, search, the drawer and zoom only restyle the drawn SVG; a filter or label change reruns the core pipeline.
import { chipText, colorVars, cssColor, defaultLabelMode, draw, iconOf, kindDash, labelModes, markerDefs, renderBody, ruleGroup, typeLabel, type Drawing, type ElkLike, type Filters } from '@flowgraph/core/browser';
import type { EdgeDef, Evidence, NodeDef, SourceGraph, Target, ViewNode } from '@flowgraph/core/browser';
import { $, clear, h, s, svgFragment } from './dom.ts';

export interface ViewerOptions {
  /** Returns an ELK instance, or null when it cannot be loaded (offline with --elk cdn). */
  elk: () => Promise<ElkLike | null>;
  /** Extra controls for the toolbar (the serve app's graph switcher). */
  toolbarStart?: HTMLElement;
  onSelect?: (id: string | null) => void;
}

const CONF = ['declared', 'inferred', 'assumed'] as const;

export class Viewer {
  g!: SourceGraph;
  d!: Drawing;
  sel: string | null = null;
  k = 1;
  filters: Filters = {};
  mode = '';
  private nb = new Map<string, ViewNode>();
  private src = new Map<string, NodeDef>();
  private root: HTMLElement;
  private svg!: SVGSVGElement;
  private vp!: SVGGElement;
  private tip!: HTMLElement;
  private info!: HTMLElement;
  private seq = 0;

  private opts: ViewerOptions;
  constructor(root: HTMLElement, opts: ViewerOptions) {
    this.root = root;
    this.opts = opts;
  }

  /** Shows a graph. With a precomputed drawing (build), ELK is not run until a filter changes. */
  async load(g: SourceGraph, drawing?: Drawing) {
    this.g = g;
    this.src = new Map(g.nodes.map(n => [n.id, n]));
    this.filters = {};
    this.mode = drawing?.mode ?? defaultLabelMode(g);
    this.sel = null;
    this.build();
    if (drawing) this.show(drawing);
    else await this.relayout();
    this.fit();
    this.fromHash();
  }

  // ---------- page skeleton ----------
  private build() {
    const g = this.g;
    clear(this.root);
    document.title = g.meta?.title ?? 'flowgraph';
    const stats = [[g.nodes.length, 'components'], [g.edges.length, 'connections'],
      ...(g.view?.stats ?? []).map(st => [g.nodes.filter(n => n.type === st.type).length, st.label] as const)] as [number, string][];
    const header = h('header', {}, h('div', {}, h('h1', {}, g.meta?.title ?? 'Data flow'), g.meta?.description ? h('p', { id: 'sub' }, g.meta.description) : null),
      h('div', { class: 'stats', id: 'stats' }, ...stats.map(([v, l]) => h('div', {}, h('b', {}, String(v)), l))));

    const bar = h('div', { class: 'bar', role: 'toolbar', 'aria-label': 'Diagram controls' });
    if (this.opts.toolbarStart) bar.append(this.opts.toolbarStart);
    const q = h('input', { type: 'search', id: 'q', placeholder: 'Find a component…', 'aria-label': 'Find a component' });
    bar.append(q);
    const quick = g.view?.quick_filters ?? [];
    if (quick.length) bar.append(h('fieldset', { id: 'fNodes' }, h('legend', {}, 'Show'), ...quick.map(f => this.check(`n_${f.id}`, f.title, true, () => this.toggle('quick', f.id)))));
    bar.append(h('fieldset', { id: 'fEdges' }, h('legend', {}, 'Edges'), ...Object.entries(g.kinds).map(([k, d]) =>
      this.check(`e_${k}`, d.label, true, () => this.toggle('kinds', k), this.swatch(k), d.description))));
    const sel = h('select', { id: 'lbl' }, ...labelModes(g).map(m => h('option', { value: m.id, selected: m.id === this.mode }, m.title)));
    sel.addEventListener('change', () => { this.mode = sel.value; void this.relayout(); });
    bar.append(h('label', {}, 'Edge labels ', sel));
    bar.append(this.check('chain', 'Trace full path', false, () => this.highlight()));
    bar.append(this.moreFilters());
    const legBtn = h('button', { id: 'legBtn', 'aria-haspopup': 'dialog' }, 'Legend');
    legBtn.addEventListener('click', () => this.legend());
    bar.append(legBtn);

    this.svg = s('svg', { id: 'g', class: 'fg', role: 'img', 'aria-label': g.meta?.title ?? 'Data flow diagram' }) as SVGSVGElement;
    this.vp = s('g', { id: 'vp' }) as SVGGElement;
    this.svg.append(s('defs', { id: 'defs' }), this.vp);
    const zoom = h('div', { class: 'zoom' },
      this.btn('zi', '+', 'Zoom in', () => { this.k = Math.min(2.5, this.k * 1.25); this.apply(); }),
      this.btn('zo', '−', 'Zoom out', () => { this.k = Math.max(0.3, this.k / 1.25); this.apply(); }),
      this.btn('zf', 'Fit width', 'Fit to width', () => this.fit()));
    const stage = h('div', { id: 'stage' }, h('div', { id: 'loading' }, 'Laying out the graph…'), this.svg as unknown as HTMLElement, zoom);
    this.info = h('aside', { id: 'info', hidden: true, 'aria-label': 'Component details' });
    const main = h('main', {}, stage, this.info);

    const kinds = h('dl', { id: 'kinds' }, ...Object.entries(g.kinds).flatMap(([k, d]) => [h('dt', {}, this.swatch(k), d.label), h('dd', {}, d.description ?? '')]));
    const notes = h('section', { class: 'notes' }, h('div', {}, h('h2', {}, 'Edge types'), kinds),
      h('div', {}, h('h2', {}, 'Notes'), h('ul', { id: 'notes' }, ...(g.meta?.notes ?? []).map(n => h('li', {}, n)),
        ...(g.meta?.assumptions ?? []).map(a => h('li', {}, h('b', {}, 'Assumption: '), a.text))),
        g.meta?.source ? h('p', { class: 'src', id: 'src' }, 'Source: ' + g.meta.source) : null));
    this.tip = h('div', { id: 'tip' });
    const leg = h('dialog', { id: 'leg', 'aria-labelledby': 'legT' });
    this.root.append(header, bar, main, notes, this.tip, leg);

    q.addEventListener('input', () => { this.sel = null; this.renderInfo(); this.highlight(); });
    q.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter') return;
      const term = q.value.trim().toLowerCase();
      const n = this.d.layout.order.map(id => this.nb.get(id)!).find(n => this.match(n, term));
      if (n) { this.select(n.id); this.center(n.id); }
    });
    this.svg.addEventListener('click', ev => { const n = (ev.target as Element).closest('.node') as SVGElement | null; this.select(n ? n.dataset.n! : null); });
    this.svg.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' || ev.key === ' ') { const n = (ev.target as Element).closest('.node') as SVGElement | null; if (n) { ev.preventDefault(); this.select(n.dataset.n!); } }
      if (ev.key === 'Escape') this.select(null);
    });
    this.svg.addEventListener('pointermove', ev => this.tooltip(ev));
    this.svg.addEventListener('pointerleave', () => { this.tip.style.display = 'none'; });
    this.info.addEventListener('click', ev => {
      const a = (ev.target as Element).closest('[data-go]') as HTMLElement | null;
      if (!a) return;
      ev.preventDefault();
      void this.go(a.dataset.go!);
    });
  }

  private check(id: string, label: string, on: boolean, change: () => void, sw?: Element, title?: string) {
    const input = h('input', { type: 'checkbox', id, checked: on });
    input.addEventListener('change', change);
    return h('label', { class: 'chip', title }, input, sw ?? null, label);
  }
  private btn(id: string, text: string, label: string, click: () => void) {
    const b = h('button', { id, 'aria-label': label }, text);
    b.addEventListener('click', click);
    return b;
  }
  private swatch(kind: string) {
    const dash = kindDash(this.g, kind);
    return s('svg', { width: '22', height: '6', 'aria-hidden': 'true', class: 'fg sw' }, s('line', { x1: '0', y1: '3', x2: '22', y2: '3', stroke: `var(--fg-k-${kind})`, 'stroke-width': '2.5', ...(dash ? { 'stroke-dasharray': dash } : {}) }));
  }

  private moreFilters() {
    const g = this.g;
    const conf = new Set(g.edges.map(e => e.confidence ?? 'declared'));
    const set = (title: string, key: 'types' | 'groups' | 'confidence', items: [string, string][]) => h('fieldset', {}, h('legend', {}, title),
      ...items.map(([id, label]) => this.check(`f_${key}_${id}`, label, true, () => this.toggle(key, id))));
    const panel = h('div', { class: 'more-panel' },
      set('Types', 'types', Object.entries(g.types).filter(([t]) => g.nodes.some(n => n.type === t)).map(([t, d]) => [t, d.label])),
      g.groups.length > 1 ? set('Groups', 'groups', g.groups.map(x => [x.id, x.title])) : null,
      conf.size > 1 || g.meta?.extraction ? set('Confidence', 'confidence', CONF.filter(c => conf.has(c)).map(c => [c, c])) : null);
    return h('details', { class: 'more', id: 'more' }, h('summary', {}, 'More filters'), panel);
  }

  private toggle(key: keyof Filters, id: string) {
    const cur = new Set(this.filters[key] as string[] | undefined);
    if (cur.has(id)) cur.delete(id); else cur.add(id);
    (this.filters as Record<string, string[]>)[key] = [...cur];
    void this.relayout();
  }

  // ---------- pipeline ----------
  async relayout() {
    const seq = ++this.seq;
    const elk = await this.opts.elk();
    if (seq !== this.seq) return;
    if (!elk) { this.offlineDim(); return; }
    const loading = $('#loading', this.root);
    loading.style.display = 'grid';
    try {
      const d = await draw(this.g, elk, { filters: this.filters, mode: this.mode });
      if (seq !== this.seq) return;
      this.show(d);
    } catch (err) {
      loading.textContent = 'Layout failed: ' + (err instanceof Error ? err.message : String(err));
    }
  }

  /** Without ELK the layout cannot change, so filtered-out components are dimmed instead. */
  private offlineDim() {
    const hiddenTypes = new Set(this.filters.types), hiddenGroups = new Set(this.filters.groups);
    this.vp.querySelectorAll<SVGElement>('.node').forEach(el => {
      const n = this.src.get(el.dataset.b!)!;
      el.classList.toggle('off', hiddenTypes.has(n.type) || hiddenGroups.has(ruleGroup(this.g, n)));
    });
    this.vp.querySelectorAll<SVGElement>('.edge').forEach(el => el.classList.toggle('off', (this.filters.kinds ?? []).includes(el.dataset.k!)));
    $('#loading', this.root).style.display = 'none';
  }

  private show(d: Drawing) {
    this.d = d;
    this.nb = new Map(d.view.nodes.map(n => [n.id, n]));
    const defs = $<SVGDefsElement>('#defs', this.svg);
    clear(defs);
    defs.append(svgFragment(markerDefs(this.g)));
    for (const decl of colorVars(this.g).split(';')) { const i = decl.indexOf(':'); this.root.style.setProperty(decl.slice(0, i), decl.slice(i + 1)); }
    clear(this.vp);
    this.vp.append(svgFragment(renderBody(this.g, d.view, d.layout, d.routed)));
    $('#loading', this.root).style.display = 'none';
    this.apply();
    if (this.sel && !d.layout.boxes[this.sel]) this.sel = null;
    this.highlight();
    this.renderInfo();
  }

  fit() {
    if (!this.d) return;
    const W = this.d.layout.width + 20;
    const r = $('#stage', this.root).getBoundingClientRect();
    this.k = Math.max(0.5, Math.min(1, (r.width - 8) / W));
    this.apply();
  }
  private apply() {
    const L = this.d.layout, W = L.width + 20, H = L.height + 20;
    this.svg.setAttribute('viewBox', `-10 -10 ${W} ${H}`);
    this.svg.setAttribute('width', String(Math.round(W * this.k)));
    this.svg.setAttribute('height', String(Math.round(H * this.k)));
  }

  // ---------- selection ----------
  select(id: string | null) {
    this.sel = id;
    this.highlight();
    this.renderInfo();
    this.opts.onSelect?.(id);
    const hash = id ? '#n=' + encodeURIComponent(id) : ' ';
    try { history.replaceState(null, '', hash === ' ' ? location.pathname + location.search : hash); } catch { /* file: URLs in some browsers */ }
  }

  private connected(id: string) {
    const E = this.d.view.edges;
    const nodes = new Set([id]), edges = new Set<number>();
    if (!($('#chain', this.root) as HTMLInputElement).checked) {
      for (const e of E) if (e.from === id || e.to === id) { edges.add(e.i); nodes.add(e.from); nodes.add(e.to); }
      return { nodes, edges };
    }
    for (const fwd of [true, false]) {
      const seen = new Set([id]), q = [id];
      while (q.length) {
        const c = q.shift()!;
        for (const e of E) {
          const [a, b] = fwd ? [e.from, e.to] : [e.to, e.from];
          if (a !== c) continue;
          edges.add(e.i); nodes.add(b);
          if (!seen.has(b)) { seen.add(b); q.push(b); }
        }
      }
    }
    return { nodes, edges };
  }

  highlight() {
    const q = ($('#q', this.root) as HTMLInputElement).value.trim().toLowerCase();
    const vp = this.vp;
    vp.classList.remove('dim');
    vp.querySelectorAll('.on,.sel,.hit').forEach(x => x.classList.remove('on', 'sel', 'hit'));
    if (this.sel) {
      const { nodes, edges } = this.connected(this.sel);
      vp.classList.add('dim');
      const bs = this.nb.get(this.sel)?.base;
      vp.querySelectorAll<SVGElement>('.node').forEach(el => {
        const id = el.dataset.n!;
        if (nodes.has(id)) el.classList.add('on');
        if (id === this.sel) el.classList.add('sel');
        else if (bs && el.dataset.b === bs) el.classList.add('on', 'hit');
      });
      vp.querySelectorAll<SVGElement>('.edge,.elab').forEach(el => { if (edges.has(Number(el.dataset.e))) el.classList.add('on'); });
    } else if (q) {
      vp.classList.add('dim');
      vp.querySelectorAll<SVGElement>('.node').forEach(el => { if (this.match(this.nb.get(el.dataset.n!)!, q)) el.classList.add('on', 'hit'); });
    }
  }

  private match(n: ViewNode, q: string) {
    const s = this.src.get(n.base)!;
    return [s.name, s.id, s.description, typeLabel(this.g, s.type), ...Object.values(s.tags ?? {})].join(' ').toLowerCase().includes(q);
  }

  /** Moves to a node; a node hidden by filters brings every filter back first. */
  async go(id: string) {
    if (!this.d.layout.boxes[id]) {
      this.filters = {};
      this.root.querySelectorAll<HTMLInputElement>('.bar input[type=checkbox]:not(#chain)').forEach(i => { i.checked = true; });
      await this.relayout();
    }
    if (!this.d.layout.boxes[id]) {
      const first = this.d.view.nodes.find(n => n.base === id && this.d.layout.boxes[n.id]);
      if (!first) return;
      id = first.id;
    }
    this.select(id);
    this.center(id);
  }

  private center(id: string) {
    const el = [...this.vp.querySelectorAll<SVGElement>('.node')].find(x => x.dataset.n === id);
    if (!el) return;
    const rm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: rm ? 'auto' : 'smooth' });
    (el as unknown as HTMLElement).focus({ preventScroll: true });
  }

  /** #n=<id>: an exact view id selects it; a base id selects its shared node, or its first copy, and highlights every copy. */
  fromHash() {
    const m = /^#n=(.+)$/.exec(location.hash);
    if (m) void this.go(decodeURIComponent(m[1]!));
  }

  // ---------- drawer ----------
  private kindTag(e: EdgeDef) {
    return h('span', { class: 'k' }, s('i', {}) as unknown as Node, this.swatch(e.kind), this.g.kinds[e.kind]?.label ?? e.kind);
  }
  private edgeDetail(e: EdgeDef) {
    const out = h('div', {});
    const parts: (Node | string)[] = [];
    if (e.label) parts.push(e.label);
    for (const [k, v] of Object.entries(e.attrs ?? {})) {
      const vals = (Array.isArray(v) ? v : [v]).filter(x => !(e.label ?? '').includes(x));
      if (!vals.length) continue;
      if (parts.length) parts.push(' · ');
      parts.push(k.replace(/_/g, ' ') + ' ');
      vals.forEach((x, i) => { if (i) parts.push(' '); parts.push(h('code', {}, x)); });
    }
    if (e.confidence && e.confidence !== 'declared') { if (parts.length) parts.push(' · '); parts.push(h('span', { class: 'conf ' + e.confidence }, e.confidence)); }
    out.append(...parts);
    return out;
  }
  private evidence(list: Evidence[] | undefined) {
    if (!list?.length) return null;
    const targets = this.g.meta?.extraction?.targets ?? [];
    return h('div', {}, h('h3', {}, `Evidence (${list.length})`), h('ul', {}, ...list.map(ev => {
      const text = `${ev.repo} · ${ev.path}${ev.line ? ':' + ev.line : ''}${ev.commit ? ' · ' + ev.commit.slice(0, 7) : ''}`;
      const url = evidenceUrl(targets.find(t => t.repo === ev.repo), ev);
      return h('li', {}, url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: 'ext' }, text) : h('span', {}, text),
        h('div', {}, ev.source + (ev.quote ? ' · ' : ''), ev.quote ? h('code', {}, ev.quote) : null));
    })));
  }

  renderInfo() {
    const el = this.info;
    clear(el);
    if (!this.sel) { el.hidden = true; return; }
    el.hidden = false;
    const v = this.nb.get(this.sel);
    if (!v) { el.hidden = true; return; }
    const n = this.src.get(v.base)!;
    const g = this.g;
    const shown = new Set(this.d.view.edges.map(e => e.i));
    const vname = (id: string) => this.src.get(this.nb.get(id)?.base ?? id)?.name ?? id;
    const x = h('button', { class: 'x', id: 'infoX', 'aria-label': 'Close details' }, '×');
    x.addEventListener('click', () => this.select(null));
    const group = g.groups.find(x => x.id === ruleGroup(g, n));
    el.append(x, h('div', { class: 'meta' }, `${typeLabel(g, n.type)} · ${group?.title ?? ''}`), h('h2', {}, n.name));
    if (n.description) el.append(h('p', { class: 'desc' }, n.description));
    const tags = Object.entries(n.tags ?? {});
    if (tags.length) el.append(h('div', { class: 'meta tags' }, ...tags.flatMap(([k, val], i) => [i ? ' · ' : '', k + ' ', h('code', {}, val)])));
    if (n.resource) el.append(h('div', { class: 'meta' }, `${n.resource.type}${n.resource.logical_id ? ' · ' + n.resource.logical_id : ''}${n.resource.stack ? ' · stack ' + n.resource.stack : ''}`));

    const copies = this.d.view.nodes.filter(x => x.base === v.base && this.d.layout.boxes[x.id]);
    if (copies.length > 1) {
      el.append(h('h3', {}, `Every place this component appears (${copies.length})`), h('ul', {}, ...copies.map(c => {
        const es = this.d.view.edges.filter(e => e.from === c.id || e.to === c.id);
        const others = es.map(e => vname(e.from === c.id ? e.to : e.from)).join(', ') || 'Unconnected';
        return h('li', {}, c.id === this.sel ? h('b', {}, 'This copy') : h('a', { href: '#n=' + encodeURIComponent(c.id), 'data-go': c.id }, others),
          h('div', {}, es.map(e => g.edges[e.i]!.label || g.kinds[e.kind]?.label || '').join(' · ')));
      })));
    }
    const ins = g.edges.map((e, i) => [e, i] as const).filter(([e]) => e.to === n.id);
    const outs = g.edges.map((e, i) => [e, i] as const).filter(([e]) => e.from === n.id);
    const goto = (id: string) => this.d.view.nodes.find(x => x.base === id && this.d.layout.boxes[x.id] && this.d.view.edges.some(e => (e.from === x.id || e.to === x.id)))?.id ?? id;
    const li = ([e, i]: readonly [EdgeDef, number], other: string) => h('li', { class: shown.has(i) ? '' : 'hidden', title: shown.has(i) ? undefined : 'Hidden by current filters' },
      h('a', { href: '#n=' + encodeURIComponent(other), 'data-go': goto(other) }, this.src.get(other)?.name ?? other), ' ', this.kindTag(e), this.edgeDetail(e));
    el.append(h('h3', {}, `Fed by (${ins.length})`), h('ul', {}, ...(ins.length ? ins.map(x => li(x, x[0].from)) : [h('li', {}, 'Nothing')])));
    el.append(h('h3', {}, `Triggers / writes to (${outs.length})`), h('ul', {}, ...(outs.length ? outs.map(x => li(x, x[0].to)) : [h('li', {}, 'Nothing')])));
    const ev = this.evidence(n.evidence);
    if (ev) el.append(ev);
    const edgeEv = [...ins, ...outs].flatMap(([e]) => e.evidence ?? []);
    if (edgeEv.length && !n.evidence?.length) { const x2 = this.evidence(edgeEv); if (x2) el.append(x2); }
    const clr = h('button', { id: 'clr' }, 'Clear selection');
    clr.addEventListener('click', () => this.select(null));
    el.append(h('p', { class: 'clr' }, clr));
  }

  // ---------- legend and tooltip ----------
  legend() {
    const g = this.g;
    const d = $<HTMLDialogElement>('#leg', this.root);
    clear(d);
    const x = h('button', { class: 'x', id: 'legX', 'aria-label': 'Close' }, '×');
    x.addEventListener('click', () => d.close());
    d.addEventListener('click', ev => { if (ev.target === d) d.close(); }, { once: true });
    const icons = new Map<string, string>();
    for (const n of this.d.view.nodes) { const id = iconOf(g, n); if (!icons.has(id)) icons.set(id, document.querySelector(`#ic-${CSS.escape(id)}`)?.getAttribute('data-title') ?? id); }
    const sw = (fill: string, dashed = false) => { const sp = h('span', { class: 'sw' + (dashed ? ' dashed' : '') }); sp.style.background = fill; return sp; };
    const types = Object.entries(g.types).filter(([t]) => g.nodes.some(n => n.type === t));
    d.append(x, h('h2', { id: 'legT' }, 'Legend'), h('ul', { id: 'legL' },
      ...types.map(([t, def]) => h('li', {}, sw(cssColor(def.color, 'node')), def.label, h('span', { class: 'n' }, String(g.nodes.filter(n => n.type === t).length)))),
      h('li', { class: 'sub' }, h('b', {}, 'Icons')),
      ...[...icons].map(([id, title]) => h('li', {}, s('svg', { width: '24', height: '24', 'aria-hidden': 'true' }, s('use', { href: `#ic-${id}` })) as unknown as Node, title)),
      Object.values(g.types).some(t => t.attach === 'owner') ? h('li', {}, sw('var(--t-dlq)'), 'Tag under a component: its dead-letter queue') : null,
      h('li', {}, sw('var(--lane)', true), 'Dashed chip or box: a per-use copy of a component'),
      g.edges.some(e => e.confidence === 'assumed') ? h('li', {}, this.swatchAssumed(), 'Faint sparse dash: an assumed connection') : null),
    h('p', { class: 'note', id: 'legN' }, 'Components are ordered by how data moves through them, from the top. Each read or write of a shared store is a small chip with a dashed border under the component that does it. A box marked ↗ is a copy of a component that lives in another section; click it to see every place it appears.'));
    d.showModal();
  }
  private swatchAssumed() {
    return s('svg', { width: '30', height: '6', 'aria-hidden': 'true' }, s('line', { x1: '0', y1: '3', x2: '30', y2: '3', stroke: 'var(--mute)', 'stroke-width': '2.5', 'stroke-dasharray': '2 6' }));
  }

  private tooltip(ev: PointerEvent) {
    const t = ev.target as Element;
    const e = t.closest('.edge') as SVGElement | null, n = t.closest('.node') as SVGElement | null;
    clear(this.tip);
    if (e) {
      const d = this.g.edges[Number(e.dataset.e)]!;
      this.tip.append(h('b', {}, `${this.src.get(d.from)?.name} → ${this.src.get(d.to)?.name}`), h('br'), `${this.g.kinds[d.kind]?.label}${d.label ? ': ' + d.label : ''}`,
        d.confidence && d.confidence !== 'declared' ? ` (${d.confidence})` : '');
    } else if (n) {
      const vn = this.nb.get(n.dataset.n!)!;
      const d = this.src.get(vn.base)!;
      this.tip.append(h('b', {}, vn.drawn === 'chip' ? chipText(this.g, vn) : d.name), ...(d.description ? [h('br'), d.description] : []));
    } else { this.tip.style.display = 'none'; return; }
    this.tip.style.display = 'block';
    this.tip.style.left = Math.min(ev.clientX + 14, innerWidth - this.tip.offsetWidth - 8) + 'px';
    this.tip.style.top = ev.clientY + 16 + 'px';
  }
}

/** File-and-line links for GitHub, GitLab and Bitbucket (mockup Q8). */
export function evidenceUrl(t: Target | undefined, ev: Evidence): string | null {
  if (!t?.url || !/^https:\/\/[^/]+\/.+/.test(t.url)) return null;
  const base = t.url.replace(/\/+$/, '').replace(/\.git$/, '');
  const ref = encodeURIComponent(ev.commit ?? t.commit);
  const path = ev.path.split('/').map(encodeURIComponent).join('/');
  const host = new URL(base).hostname;
  if (host === 'github.com' || host.endsWith('.github.com')) return `${base}/blob/${ref}/${path}${ev.line ? '#L' + ev.line : ''}`;
  if (host.includes('gitlab')) return `${base}/-/blob/${ref}/${path}${ev.line ? '#L' + ev.line : ''}`;
  if (host === 'bitbucket.org') return `${base}/src/${ref}/${path}${ev.line ? '#lines-' + ev.line : ''}`;
  return null;
}
