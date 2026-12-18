// diff <a> <b>: nodes and edges added, removed or changed between two graphs.
import type { EdgeDef, NodeDef, SourceGraph } from '@flowgraph/core';

export interface FieldChange { from: unknown; to: unknown }
export interface DiffReport {
  same: boolean;
  by: 'id' | 'key';
  summary: { nodes_added: number; nodes_removed: number; nodes_changed: number; edges_added: number; edges_removed: number; edges_changed: number };
  nodes: { added: { id: string; type: string; name: string }[]; removed: { id: string; type: string; name: string }[]; changed: { id: string; fields: Record<string, FieldChange> }[] };
  edges: { added: { edge: string; kind: string; label?: string }[]; removed: { edge: string; kind: string; label?: string }[]; changed: { edge: string; fields: Record<string, FieldChange> }[] };
}

const NODE_FIELDS = ['type', 'name', 'description', 'group', 'tags', 'icon', 'copy', 'split_by', 'key', 'resource'] as const;
const EDGE_FIELDS = ['label', 'spine', 'channel', 'cross_group', 'attrs', 'confidence'] as const;
const json = (v: unknown) => JSON.stringify(v ?? null, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
const evidenceSet = (ev: NodeDef['evidence']) => (ev ?? []).map(e => `${e.repo}:${e.path}:${e.line ?? ''}`).sort();

function fields<T extends object>(a: T, b: T, names: readonly (keyof T)[], withEvidence: boolean) {
  const out: Record<string, FieldChange> = {};
  for (const f of names) if (json(a[f]) !== json(b[f])) out[String(f)] = { from: a[f] ?? null, to: b[f] ?? null };
  if (withEvidence) {
    const ea = evidenceSet((a as { evidence?: NodeDef['evidence'] }).evidence), eb = evidenceSet((b as { evidence?: NodeDef['evidence'] }).evidence);
    if (json(ea) !== json(eb)) out.evidence = { from: ea, to: eb };
  }
  return out;
}

export function diff(a: SourceGraph, b: SourceGraph, opts: { by?: 'id' | 'key'; evidence?: boolean } = {}): DiffReport {
  const by = opts.by ?? 'id';
  const ident = (n: NodeDef) => (by === 'key' && n.key ? n.key : n.id);
  const na = new Map(a.nodes.map(n => [ident(n), n])), nb = new Map(b.nodes.map(n => [ident(n), n]));
  const idToIdent = (g: SourceGraph) => new Map(g.nodes.map(n => [n.id, ident(n)]));
  const ia = idToIdent(a), ib = idToIdent(b);
  const brief = (n: NodeDef) => ({ id: n.id, type: n.type, name: n.name });
  const nodes: DiffReport['nodes'] = { added: [], removed: [], changed: [] };
  for (const [k, n] of nb) if (!na.has(k)) nodes.added.push(brief(n));
  for (const [k, n] of na) if (!nb.has(k)) nodes.removed.push(brief(n));
  for (const [k, n] of na) { const m = nb.get(k); if (!m) continue; const f = fields(n, m, by === 'key' ? [...NODE_FIELDS, 'id' as keyof NodeDef] : NODE_FIELDS, opts.evidence !== false); if (Object.keys(f).length) nodes.changed.push({ id: m.id, fields: f }); }

  const edgeKeys = (g: SourceGraph, ids: Map<string, string>) => {
    const out = new Map<string, EdgeDef>(), n = new Map<string, number>();
    for (const e of g.edges) {
      const base = `${ids.get(e.from) ?? e.from}>${ids.get(e.to) ?? e.to}#${e.kind}${e.channel ? ':' + e.channel : ''}`;
      const i = (n.get(base) ?? 0) + 1;
      n.set(base, i);
      out.set(i > 1 ? `${base}~${i}` : base, e);
    }
    return out;
  };
  const ea = edgeKeys(a, ia), eb = edgeKeys(b, ib);
  const show = (k: string, e: EdgeDef) => ({ edge: k.split('#')[0]!, kind: e.kind, ...(e.label ? { label: e.label } : {}) });
  const edges: DiffReport['edges'] = { added: [], removed: [], changed: [] };
  for (const [k, e] of eb) if (!ea.has(k)) edges.added.push(show(k, e));
  for (const [k, e] of ea) if (!eb.has(k)) edges.removed.push(show(k, e));
  for (const [k, e] of ea) { const m = eb.get(k); if (!m) continue; const f = fields(e, m, EDGE_FIELDS, opts.evidence !== false); if (Object.keys(f).length) edges.changed.push({ edge: k.split('#')[0]!, fields: f }); }

  const summary = { nodes_added: nodes.added.length, nodes_removed: nodes.removed.length, nodes_changed: nodes.changed.length, edges_added: edges.added.length, edges_removed: edges.removed.length, edges_changed: edges.changed.length };
  return { same: Object.values(summary).every(v => v === 0), by, summary, nodes, edges };
}
