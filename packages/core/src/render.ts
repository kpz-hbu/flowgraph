// Step 6 · Render: the SVG, with colours as theme tokens for light and dark. Ported from the reference page's draw.
// All graph text goes through esc(); nothing from the graph is ever inserted as markup.
import { chipText, typeLabel, type Layout } from './layout.ts';
import type { Routed } from './route.ts';
import type { ViewGraph, ViewNode } from './transform.ts';
import type { Color, SourceGraph } from './types.ts';
import { ICON_COLUMN } from './measure.ts';

export interface Icon { viewBox: string; body: string; title?: string }
export type IconPack = Record<string, Icon>;

export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const DASH = { solid: '', dashed: '5 4', dotted: '2 3' } as const;
export const ASSUMED_DASH = '2 6';

/** CSS value for a colour: a theme token, or explicit light/dark values. */
export const cssColor = (c: Color | undefined, fallback: string) =>
  c === undefined ? `var(--${fallback})` : typeof c === 'string' ? `var(--${c})` : `light-dark(${c.light},${c.dark})`;

/** Per-graph colour variables: --fg-t-<type> and --fg-k-<kind>. */
export function colorVars(g: SourceGraph): string {
  const t = Object.entries(g.types).map(([id, d]) => `--fg-t-${id}:${cssColor(d.color, 'node')}`);
  const k = Object.entries(g.kinds).map(([id, d]) => `--fg-k-${id}:${cssColor(d.color, 'k7')}`);
  return [...t, ...k].join(';');
}

export const iconOf = (g: SourceGraph, n: { base: string; type: string }) =>
  g.nodes.find(x => x.id === n.base)?.icon ?? g.types[n.type]?.icon ?? 'ext';

export const kindDash = (g: SourceGraph, kind: string) => DASH[g.kinds[kind]?.line ?? 'solid'];

/** Icon symbols used by the graph, as <symbol id="ic-..."> elements. */
export function iconDefs(g: SourceGraph, icons: IconPack, used?: Set<string>): string {
  const ids = used ?? new Set([...Object.values(g.types).map(t => t.icon), ...g.nodes.map(n => n.icon)].filter((x): x is string => !!x));
  return [...ids].sort().filter(id => icons[id]).map(id => `<symbol id="ic-${esc(id)}" viewBox="${esc(icons[id]!.viewBox)}" data-title="${esc(icons[id]!.title ?? id)}">${icons[id]!.body}</symbol>`).join('');
}

export function markerDefs(g: SourceGraph): string {
  return Object.keys(g.kinds).map(k => `<marker id="m_${k}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1L10,5L0,9z" fill="var(--fg-k-${k})"/></marker>`).join('');
}

const n2 = (n: number) => String(Math.round(n * 100) / 100);

/** The diagram body: sections, edges, labels and nodes. Wrap it in an <svg> with renderSvg or the runtime. */
export function renderBody(g: SourceGraph, view: ViewGraph, L: Layout, routed: Routed[]): string {
  const nb = new Map(view.nodes.map(n => [n.id, n]));
  const groupShort = new Map(g.groups.map(x => [x.id, x.short ?? x.title]));
  let h = L.sections.map(s => `<g class="lane" data-g="${esc(s.group)}"><rect x="${n2(s.x)}" y="${n2(s.y)}" width="${n2(s.w)}" height="${n2(s.h)}" rx="14"/><text x="${n2(s.x + 20)}" y="${n2(s.y + 28)}">${esc(s.title)}</text></g>`).join('');
  const labs: string[] = [];
  h += '<g id="edges">' + routed.map(r => {
    const e = g.edges[r.i]!;
    const assumed = e.confidence === 'assumed';
    const cls = [r.route === 'float' ? 'float' : r.route === 'stub' || r.route === 'chip' ? 'stub' : r.long ? 'long' : '', assumed ? 'assumed' : ''].filter(Boolean).join(' ');
    if (r.label) {
      const b = r.label;
      labs.push(`<g class="elab${r.long ? ' long' : ''}" data-e="${r.i}"><rect x="${n2(b.x - 2)}" y="${n2(b.y)}" width="${n2(b.width + 4)}" height="${n2(b.height)}" rx="4"/><text x="${n2(b.x + b.width / 2)}" y="${n2(b.y + 11)}" text-anchor="middle">${esc(b.text)}</text></g>`);
    }
    const dash = assumed ? ASSUMED_DASH : kindDash(g, e.kind);
    return `<g class="edge${cls ? ' ' + cls : ''}" data-e="${r.i}" data-k="${esc(e.kind)}"${e.confidence ? ` data-c="${e.confidence}"` : ''}><path d="${r.d}" stroke="var(--fg-k-${e.kind})"${dash ? ` stroke-dasharray="${dash}"` : ''} marker-end="url(#m_${e.kind})"/><path class="hit" d="${r.d}"/></g>`;
  }).join('') + `</g><g id="labs">${labs.join('')}</g>`;

  const fedByTags = (n: ViewNode) => view.edges.filter(e => e.to === n.id && nb.get(e.from)?.drawn === 'tag').length;
  h += '<g id="nodes">' + L.order.map(id => {
    const c = L.boxes[id]!;
    const n = nb.get(id)!;
    const fill = `var(--fg-t-${n.type})`;
    const icon = esc(iconOf(g, n));
    const head = (cls: string) => `<g class="${cls}" data-n="${esc(n.id)}" data-b="${esc(n.base)}" transform="translate(${n2(c.x)},${n2(c.y)})" tabindex="0" role="button" aria-label="${esc(n.name)}">`;
    if (c.drawn === 'chip')
      return head('node pill chip copy') + `<rect width="${n2(c.width)}" height="${n2(c.height)}" rx="5" fill="${fill}"/><use href="#ic-${icon}" x="5" y="4" width="14" height="14"/><text x="25" y="15">${esc(chipText(g, n))}</text></g>`;
    if (c.drawn === 'tag')
      return head('node pill') + `<rect width="${n2(c.width)}" height="${n2(c.height)}" rx="5" fill="${fill}"/><use href="#ic-${icon}" x="6" y="${n2((c.height - 14) / 2)}" width="14" height="14"/>` + c.lines.map((l, i) => `<text x="27" y="${17 + i * 13}">${esc(l)}</text>`).join('') + '</g>';
    const extra = fedByTags(n);
    const baseNode = nb.get(n.base);
    const ref = n.form === 'reference' ? ` · in ${baseNode ? groupShort.get(baseNode.group) ?? 'another group' : 'another group'} ↗` : '';
    return head(`node${n.form !== 'node' ? ' copy' : ''}`) + `<rect width="${n2(c.width)}" height="${n2(c.bh)}" rx="7" fill="${fill}"/><use href="#ic-${icon}" x="8" y="${n2((c.bh - 28) / 2)}" width="28" height="28"/>`
      + `<text class="ty" x="${10 + ICON_COLUMN}" y="15">${esc(typeLabel(g, n.type))}${esc(ref)}${extra ? ` · fed by ${extra} DLQs` : ''}</text>`
      + c.lines.map((l, i) => `<text class="nm" x="${10 + ICON_COLUMN}" y="${31 + i * 15}">${esc(l)}</text>`).join('') + '</g>';
  }).join('') + '</g>';
  return h;
}

/** A complete standalone SVG document (for `flowgraph render`). */
export function renderSvg(g: SourceGraph, view: ViewGraph, L: Layout, routed: Routed[], opts: { icons: IconPack; css: string; theme?: 'light' | 'dark' }): string {
  const W = L.width + 20, H = L.height + 20;
  const used = new Set(view.nodes.map(n => iconOf(g, n)));
  return `<svg xmlns="http://www.w3.org/2000/svg" class="fg" viewBox="-10 -10 ${n2(W)} ${n2(H)}" width="${Math.round(W)}" height="${Math.round(H)}" style="color-scheme:${opts.theme ?? 'light'};${colorVars(g)}">`
    + `<style>${opts.css}</style><defs>${markerDefs(g)}${iconDefs(g, opts.icons, used)}</defs><rect class="bg" x="-10" y="-10" width="${n2(W)}" height="${n2(H)}"/>`
    + `<g id="vp">${renderBody(g, view, L, routed)}</g></svg>`;
}
