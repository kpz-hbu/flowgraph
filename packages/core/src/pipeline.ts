// Filters run on the source graph, then transform, layout and route rerun. Shared by build, serve and the page.
import { layout, type ElkLike, type Layout } from './layout.ts';
import { matchWhen, ruleGroup } from './rules.ts';
import { route, type Routed } from './route.ts';
import { transform, type ViewGraph, type Visible } from './transform.ts';
import type { Confidence, SourceGraph } from './types.ts';
import { defaultLabelMode } from './labels.ts';

export interface Filters {
  /** view.quick_filters ids that are unchecked: their nodes are hidden. */
  quick?: string[];
  types?: string[];
  groups?: string[];
  kinds?: string[];
  confidence?: Confidence[];
}

export function visible(g: SourceGraph, f: Filters = {}): Visible {
  const hideType = new Set(f.types ?? []), hideGroup = new Set(f.groups ?? []), hideKind = new Set(f.kinds ?? []), hideConf = new Set(f.confidence ?? []);
  const quick = (g.view?.quick_filters ?? []).filter(q => f.quick?.includes(q.id));
  const nodes = new Set<string>();
  for (const n of g.nodes) {
    const grp = ruleGroup(g, n);
    if (hideType.has(n.type) || hideGroup.has(grp)) continue;
    if (quick.some(q => matchWhen(g, n, q.when, grp))) continue;
    nodes.add(n.id);
  }
  const edges = new Set<number>();
  g.edges.forEach((e, i) => {
    if (hideKind.has(e.kind)) return;
    if (hideConf.has(e.confidence ?? 'declared')) return;
    if (nodes.has(e.from) && nodes.has(e.to)) edges.add(i);
  });
  return { nodes, edges };
}

export const isFiltered = (f: Filters) => Object.values(f).some(v => Array.isArray(v) && v.length > 0);

export interface Drawing { view: ViewGraph; layout: Layout; routed: Routed[]; mode: string }

export async function draw(g: SourceGraph, elk: ElkLike, opts: { filters?: Filters; mode?: string } = {}): Promise<Drawing> {
  const mode = opts.mode ?? defaultLabelMode(g);
  const view = transform(g, opts.filters && isFiltered(opts.filters) ? visible(g, opts.filters) : undefined);
  const L = await layout(g, view, mode, elk);
  return { view, layout: L, routed: route(view, L), mode };
}
