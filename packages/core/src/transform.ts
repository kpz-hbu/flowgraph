// Step 2 · Transform: the source graph becomes the drawn journey graph in six fixed steps.
// Ported from the original single-file page's journey builder, with each hard-coded rule replaced by its flowgraph/v1 field.
import { ruleGroup } from './rules.ts';
import type { CrossGroup, EdgeDef, NodeDef, SourceGraph } from './types.ts';

/** node: the shared node; copy: a per-use copy; split: one copy per channel; reference: a copy drawn in another group. */
export type Form = 'node' | 'copy' | 'split' | 'reference';
/** How a view node is drawn: a laid-out box, a chip under its owner, or a tag under its owner. */
export type Drawn = 'node' | 'chip' | 'tag';
/** layout: laid out by ELK; stub: owner to tag; chip: owner to chip; float: a curve shown only when highlighted. */
export type Route = 'layout' | 'stub' | 'chip' | 'float';

export interface ViewNode {
  id: string;
  base: string;
  form: Form;
  group: string;
  type: string;
  name: string;
  drawn: Drawn;
  /** The node a chip or tag hangs under. */
  owner?: string;
  channel?: string;
}
export interface ViewEdge {
  /** Index of the edge in the source graph. */
  i: number;
  from: string;
  to: string;
  kind: string;
  route: Route;
}
export interface ViewGraph {
  nodes: ViewNode[];
  edges: ViewEdge[];
  /** Chips under each owner, in edge order. */
  chips: Record<string, string[]>;
  /** The tag under each owner. */
  /** Tags under each owner, in edge order: an owner can have several DLQs. */
  tags: Record<string, string[]>;
}

/** What the filters left visible. Edges are source indexes. */
export interface Visible { nodes: Set<string>; edges: Set<number> }

export function transform(g: SourceGraph, vis?: Visible): ViewGraph {
  const byId = new Map(g.nodes.map(n => [n.id, n]));
  const srcEdges: [EdgeDef, number][] = g.edges.map((e, i) => [e, i] as [EdgeDef, number])
    .filter(([e, i]) => !vis || (vis.edges.has(i) && vis.nodes.has(e.from) && vis.nodes.has(e.to)));
  const srcNodes = g.nodes.filter(n => !vis || vis.nodes.has(n.id));
  const primary = g.groups[0]!.id;
  const perUse = (n: NodeDef) => !n.split_by && (n.copy ?? g.types[n.type]?.copy) === 'per_use';
  const triggers = (e: EdgeDef) => g.kinds[e.kind]?.triggers === true;
  const failure = (e: EdgeDef) => g.kinds[e.kind]?.failure === true;

  const nodes: ViewNode[] = [];
  const nb = new Map<string, ViewNode>();
  const count = new Map<string, number>();
  const add = (v: ViewNode) => { nodes.push(v); nb.set(v.id, v); return v.id; };
  const make = (n: NodeDef, id: string, form: Form, extra: Partial<ViewNode> = {}): ViewNode =>
    ({ id, base: n.id, form, group: '', type: n.type, name: n.name, drawn: 'node', ...extra });
  const shared = (id: string) => nb.has(id) ? id : add(make(byId.get(id)!, id, 'node'));
  const copy = (id: string) => {
    const c = (count.get(id) ?? 0) + 1;
    count.set(id, c);
    return add(make(byId.get(id)!, `${id}~${c}`, 'copy'));
  };
  const split = (id: string, ch: string) => nb.has(`${id}~${ch}`) ? `${id}~${ch}` : add(make(byId.get(id)!, `${id}~${ch}`, 'split', { channel: ch }));

  // 1 · Split and 2 · Copy per use, in one pass over the edges so node order matches the reference page.
  const edges: ViewEdge[] = srcEdges.map(([e, i]) => {
    const a = byId.get(e.from)!, b = byId.get(e.to)!;
    let copyFrom = !e.spine && perUse(a) && !triggers(e);
    const copyTo = !e.spine && perUse(b);
    if (copyFrom && copyTo) copyFrom = false; // both ends per use: copy the target end only
    const end = (n: NodeDef, c: boolean) => n.split_by === 'channel' && e.channel ? split(n.id, e.channel) : c ? copy(n.id) : shared(n.id);
    const from = end(a, copyFrom);
    const to = end(b, copyTo);
    return { i, from, to, kind: e.kind, route: 'layout' as Route };
  });
  // Nodes without visible edges are still drawn once.
  for (const n of srcNodes) if (!nb.has(n.id) && !count.has(n.id) && !nodes.some(x => x.base === n.id)) shared(n.id);

  // 3 · Assign groups.
  const failOwners = new Map<string, string[]>();
  for (const [e] of srcEdges) if (failure(e)) failOwners.set(e.to, [...(failOwners.get(e.to) ?? []), e.from]);
  for (const v of nodes) {
    if (v.form !== 'node') continue;
    const n = byId.get(v.base)!;
    const owners = failOwners.get(n.id);
    v.group = !n.group && g.types[n.type]?.role === 'dead_letter' && owners?.length === 1
      ? ruleGroup(g, byId.get(owners[0]!)!)
      : ruleGroup(g, n);
  }
  for (const e of edges) {
    const a = nb.get(e.from)!, b = nb.get(e.to)!;
    if (a.form !== 'node' && !a.group) a.group = b.group || ruleGroup(g, byId.get(b.base)!);
    if (b.form !== 'node' && !b.group) b.group = a.group || ruleGroup(g, byId.get(a.base)!);
  }

  // 4 · Reference copies for edges between groups.
  const hidden = new Set<ViewEdge>();
  for (const e of edges) {
    const a = nb.get(e.from)!, b = nb.get(e.to)!;
    if (a.group === b.group) continue;
    const src = g.edges[e.i]!;
    const mode: CrossGroup = src.cross_group ?? g.types[byId.get(a.base)!.type]?.cross_group ?? g.kinds[e.kind]?.cross_group ?? 'ref';
    if (mode === 'link') continue;
    if (mode === 'hide') { hidden.add(e); continue; }
    const side = a.group === primary ? 'from' : b.group === primary ? 'to' : 'to';
    const keep = side === 'from' ? b : a;
    const r = nb.get(e[side])!;
    const c = (count.get(r.base) ?? 0) + 1;
    count.set(r.base, c);
    e[side] = add(make(byId.get(r.base)!, `${r.base}~${c}`, 'reference', { group: keep.group }));
  }
  const kept = edges.filter(e => !hidden.has(e));

  // 5 · Attach: a node whose type has attach: owner and exactly one inbound failure edge becomes a tag; an owner can carry several.
  const tags: Record<string, string[]> = {};
  const inFail = new Map<string, ViewEdge[]>();
  for (const e of kept) if (failure(g.edges[e.i]!)) inFail.set(e.to, [...(inFail.get(e.to) ?? []), e]);
  for (const v of nodes) {
    if (v.form !== 'node' || g.types[v.type]?.attach !== 'owner') continue;
    const f = inFail.get(v.id);
    if (f?.length !== 1) continue;
    const owner = nb.get(f[0]!.from)!;
    if (owner.drawn !== 'node') continue;
    v.drawn = 'tag'; v.owner = owner.id; (tags[owner.id] ??= []).push(v.id);
  }
  for (const e of kept) {
    const a = nb.get(e.from)!, b = nb.get(e.to)!;
    if (b.drawn === 'tag' && b.owner === a.id && failure(g.edges[e.i]!)) e.route = 'stub';
    else if (a.drawn === 'tag' || b.drawn === 'tag') e.route = 'float';
  }

  // 6 · Chips: a per-use copy linked to one owner hangs under it and leaves the layout.
  const chips: Record<string, string[]> = {};
  for (const e of kept) {
    if (e.route !== 'layout') continue;
    const a = nb.get(e.from)!, b = nb.get(e.to)!;
    const c = a.form === 'copy' ? a : b.form === 'copy' ? b : null;
    if (!c) continue;
    const o = c === a ? b : a;
    if (o.drawn !== 'node') continue;
    c.drawn = 'chip'; c.owner = o.id;
    (chips[o.id] ??= []).push(c.id);
    e.route = 'chip';
  }
  // Edges between laid-out nodes of different groups (cross_group: link) are not part of any group's layout.
  for (const e of kept) if (e.route === 'layout' && nb.get(e.from)!.group !== nb.get(e.to)!.group) e.route = 'float';

  return { nodes, edges: kept, chips, tags };
}
