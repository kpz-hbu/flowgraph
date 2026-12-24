// Step 4 · Layout: ELK layered, top to bottom, one run per group; chips and tags placed under their owners.
// Ported from the reference page's layoutJourney.
import { edgeLabel } from './labels.ts';
import { CHIP_HEIGHT, CHIP_INDENT, CHIP_STEP, chipWidth, labelSize, nodeSize, tagSize } from './measure.ts';
import type { SourceGraph } from './types.ts';
import type { ViewGraph, ViewNode } from './transform.ts';

/** The subset of the elkjs API that layout needs, so the CLI and the page can pass their own instance. */
export interface ElkLike { layout(graph: ElkGraph): Promise<ElkGraph> }
export interface ElkPoint { x: number; y: number }
export interface ElkSection { startPoint: ElkPoint; endPoint: ElkPoint; bendPoints?: ElkPoint[] }
export interface ElkLabel { text: string; width: number; height: number; x?: number; y?: number }
export interface ElkEdge { id: string; sources: string[]; targets: string[]; labels?: ElkLabel[]; sections?: ElkSection[] }
export interface ElkNode { id: string; width: number; height: number; x?: number; y?: number }
export interface ElkGraph { id: string; layoutOptions?: Record<string, string>; children?: ElkNode[]; edges?: ElkEdge[]; width?: number; height?: number }

export const DEFAULT_ELK: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.layered.spacing.nodeNodeBetweenLayers': '40',
  'elk.spacing.nodeNode': '22',
  'elk.layered.spacing.edgeNodeBetweenLayers': '12',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '6',
  'elk.spacing.edgeEdge': '6',
  'elk.spacing.edgeLabel': '2',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.crossingMinimization.thoroughness': '25',
  'elk.layered.cycleBreaking.strategy': 'DEPTH_FIRST',
  'elk.edgeLabels.inline': 'true',
  'elk.layered.considerModelOrder.strategy': 'PREFER_EDGES',
  'elk.separateConnectedComponents': 'false',
};
export const DEFAULT_ELK_ROW: Record<string, string> = {
  'elk.separateConnectedComponents': 'true',
  'elk.aspectRatio': '1.3',
  'elk.spacing.componentComponent': '36',
};

export interface Box {
  id: string;
  drawn: 'node' | 'chip' | 'tag';
  owner?: string;
  x: number;
  y: number;
  width: number;
  /** Full height: for a laid-out node this includes its tag and chips. */
  height: number;
  /** Height of the node's own box. */
  bh: number;
  /** Wrapped name lines (nodes and tags). */
  lines: string[];
}
export interface Section { group: string; title: string; x: number; y: number; w: number; h: number }
export interface LaidEdge { i: number; sections: ElkSection[]; label?: { text: string; x: number; y: number; width: number; height: number } }
export interface Layout {
  width: number;
  height: number;
  mode: string;
  sections: Section[];
  boxes: Record<string, Box>;
  /** Box ids in draw order: laid-out nodes, then each one's tag and chips. */
  order: string[];
  edges: LaidEdge[];
}

export const typeLabel = (g: SourceGraph, type: string) => g.types[type]?.label ?? type;
export const chipText = (g: SourceGraph, n: Pick<ViewNode, 'type' | 'name'>) => `${g.types[n.type]?.short ?? typeLabel(g, n.type)} · ${n.name}`;

const SECTION_PAD_X = 20, SECTION_TOP = 52, SECTION_EXTRA_H = 72, SECTION_EXTRA_W = 40, SECTION_GAP = 60;

export async function layout(g: SourceGraph, view: ViewGraph, mode: string, elk: ElkLike): Promise<Layout> {
  const nb = new Map(view.nodes.map(n => [n.id, n]));
  const size = new Map(view.nodes.map(n => [n.id, nodeSize(typeLabel(g, n.type), n.name)]));
  const tagOf = view.tags, chipsOf = view.chips;
  const tagS = (id: string) => tagSize(nb.get(id)!.name);
  const cw = (id: string) => chipWidth(chipText(g, nb.get(id)!));
  const tagsH = (id: string) => (tagOf[id] ?? []).reduce((h, t) => h + tagS(t).height + 8, 0);
  const W = (n: ViewNode) => Math.max(size.get(n.id)!.width, ...(tagOf[n.id] ?? []).map(t => tagS(t).width), chipsOf[n.id] ? CHIP_INDENT + Math.max(...chipsOf[n.id]!.map(cw)) : 0);
  const H = (n: ViewNode) => size.get(n.id)!.height + tagsH(n.id) + (chipsOf[n.id] ? 6 + chipsOf[n.id]!.length * CHIP_STEP - 4 : 0);

  const base = { ...DEFAULT_ELK, ...(g.layout?.elk ?? {}) };
  const row = { ...DEFAULT_ELK_ROW, ...(g.layout?.elk_row ?? {}) };
  const laid = view.nodes.filter(n => n.drawn === 'node');
  const children: ElkNode[] = laid.map(n => ({ id: n.id, width: W(n), height: H(n) }));
  const elkEdges: ElkEdge[] = view.edges.filter(e => e.route === 'layout').map(e => {
    const t = edgeLabel(g, g.edges[e.i]!, mode);
    return { id: 'e' + e.i, sources: [e.from], targets: [e.to], labels: t ? [{ text: t, ...labelSize(t) }] : [] };
  });

  const L: Layout = { width: 0, height: 0, mode, sections: [], boxes: {}, order: [], edges: [] };
  let y = 0, x = 0, TW = 0, rowH = 0;
  for (const [gi, grp] of g.groups.entries()) {
    const ch = children.filter(c => nb.get(c.id)!.group === grp.id);
    if (!ch.length) continue;
    const ids = new Set(ch.map(c => c.id));
    const stack = (grp.arrange ?? (gi === 0 ? 'stack' : 'row')) === 'stack';
    const opts = stack ? { ...base } : { ...base, ...row };
    const sub: ElkGraph = {
      id: grp.id, layoutOptions: opts,
      children: ch.map(c => ({ ...c })),
      edges: elkEdges.filter(e => ids.has(e.sources[0]!) && ids.has(e.targets[0]!)).map(e => ({ ...e, labels: e.labels?.map(l => ({ ...l })) })),
    };
    let r: ElkGraph;
    try { r = await elk.layout(sub); } catch {
      // elkjs 0.9.3 can throw a NullPointerException with considerModelOrder; retry without it, as the page does
      delete opts['elk.layered.considerModelOrder.strategy'];
      sub.children = ch.map(c => ({ ...c }));
      sub.edges = elkEdges.filter(e => ids.has(e.sources[0]!) && ids.has(e.targets[0]!)).map(e => ({ ...e, labels: e.labels?.map(l => ({ ...l })) }));
      r = await elk.layout(sub);
    }
    const rw = r.width ?? 0, rh = r.height ?? 0;
    if (stack) { if (x > 0) { y += rowH + SECTION_GAP; x = 0; rowH = 0; } }
    else if (x > 0 && x + rw > TW) { y += rowH + SECTION_GAP; x = 0; rowH = 0; }
    const ox = x + SECTION_PAD_X, oy = y + SECTION_TOP;
    for (const c of r.children ?? []) {
      const s = size.get(c.id)!;
      L.boxes[c.id] = { id: c.id, drawn: 'node', x: c.x! + ox, y: c.y! + oy, width: c.width, height: c.height, bh: s.height, lines: s.lines };
      L.order.push(c.id);
    }
    for (const le of r.edges ?? []) {
      const sections = (le.sections ?? []).map(s => ({
        startPoint: { x: s.startPoint.x + ox, y: s.startPoint.y + oy },
        endPoint: { x: s.endPoint.x + ox, y: s.endPoint.y + oy },
        bendPoints: (s.bendPoints ?? []).map(p => ({ x: p.x + ox, y: p.y + oy })),
      }));
      const lb = le.labels?.[0];
      L.edges.push({ i: Number(le.id.slice(1)), sections, ...(lb ? { label: { text: lb.text, x: lb.x! + ox, y: lb.y! + oy, width: lb.width, height: lb.height } } : {}) });
    }
    L.sections.push({ group: grp.id, title: grp.title, x, y, w: rw + SECTION_EXTRA_W, h: rh + SECTION_EXTRA_H });
    if (stack) { y += rh + SECTION_EXTRA_H + SECTION_GAP; TW = Math.max(TW, rw + SECTION_EXTRA_W); }
    else { x += rw + SECTION_EXTRA_W + SECTION_GAP; rowH = Math.max(rowH, rh + SECTION_EXTRA_H); TW = Math.max(TW, x - SECTION_GAP); }
  }
  L.width = TW;
  L.height = x > 0 ? y + rowH : y - SECTION_GAP;
  // keep source order of edges, as the page draws them
  L.edges.sort((a, b) => a.i - b.i);

  // tags and chips under their owners
  for (const id of [...L.order]) {
    const c = L.boxes[id]!;
    let yy = c.y + c.bh + 6, ty = c.y + c.bh + 8;
    for (const d of tagOf[id] ?? []) {
      const t = tagS(d);
      L.boxes[d] = { id: d, drawn: 'tag', owner: id, x: c.x, y: ty, width: c.width, height: t.height, bh: t.height, lines: t.lines };
      L.order.push(d);
      ty += t.height + 8;
      yy = ty - 2;
    }
    for (const k of chipsOf[id] ?? []) {
      L.boxes[k] = { id: k, drawn: 'chip', owner: id, x: c.x + CHIP_INDENT, y: yy, width: cw(k), height: CHIP_HEIGHT, bh: CHIP_HEIGHT, lines: [] };
      L.order.push(k);
      yy += CHIP_STEP;
    }
  }
  return L;
}
