// merge <part…>: one graph from partial files. Nodes with the same key are joined; conflicts are listed, not hidden.
import type { EdgeDef, Meta, NodeDef, SourceGraph } from '@flowgraph/core';
import { snake } from './template.ts';

export interface Conflict { kind: 'type' | 'kind' | 'group' | 'node-field' | 'id-collision' | 'edge-field'; subject: string; field?: string; values: { file: string; value: unknown }[]; resolution: string }
export interface MergeResult { graph: SourceGraph; conflicts: Conflict[]; joined: { key: string; ids: string[]; into: string }[] }

const json = (v: unknown) => JSON.stringify(v ?? null);
const CONF_RANK = { declared: 3, inferred: 2, assumed: 1 } as const;
const repoOf = (g: SourceGraph, file: string) => g.meta?.extraction?.targets?.[0]?.repo ?? file;
/** A node that defines its resource beats a node that only refers to it from another repository. */
const weight = (n: NodeDef) => (n.resource?.logical_id ? 2 : 0) + (n.type !== 'external' ? 1 : 0);

export function merge(parts: { file: string; graph: SourceGraph }[]): MergeResult {
  if (!parts.length) throw new Error('merge needs at least one partial graph');
  const conflicts: Conflict[] = [];
  const first = parts[0]!.graph;
  const out: SourceGraph = { schema: 'flowgraph/v1', meta: {}, ...(first.icons ? { icons: first.icons } : {}), types: {}, kinds: {}, groups: [], group_rules: [], nodes: [], edges: [] };
  if (first.view) out.view = first.view;
  if (first.layout) out.layout = first.layout;

  // types, kinds, groups: union; a different definition under the same name is a conflict, and the first one stays
  for (const [field, kind] of [['types', 'type'], ['kinds', 'kind']] as const) {
    const seen = new Map<string, string>();
    for (const { file, graph } of parts) for (const [name, def] of Object.entries(graph[field] ?? {})) {
      if (!(name in out[field])) { (out[field] as Record<string, unknown>)[name] = def; seen.set(name, file); continue; }
      if (json(out[field][name]) !== json(def)) conflicts.push({ kind, subject: name, values: [{ file: seen.get(name)!, value: out[field][name] }, { file, value: def }], resolution: `kept the definition from ${seen.get(name)}` });
    }
  }
  for (const { file, graph } of parts) for (const gr of graph.groups ?? []) {
    const have = out.groups.find(x => x.id === gr.id);
    if (!have) out.groups.push(gr);
    else if (json(have) !== json(gr)) conflicts.push({ kind: 'group', subject: gr.id, values: [{ file, value: gr }], resolution: 'kept the first definition' });
  }
  const rules = parts.flatMap(p => p.graph.group_rules ?? []);
  const seenRule = new Set<string>();
  const specific = rules.filter(r => r.when && !seenRule.has(json(r)) && seenRule.add(json(r)));
  const fallback = rules.find(r => !r.when);
  out.group_rules = [...specific, ...(fallback ? [fallback] : [])];
  if (!out.group_rules.length) delete out.group_rules;

  // nodes, joined by key
  const byKey = new Map<string, { node: NodeDef; file: string }>();
  const byId = new Map<string, { node: NodeDef; file: string }>();
  const idMaps = parts.map(() => new Map<string, string>());
  const joined = new Map<string, string[]>();
  // defining nodes first, so they give the merged node its id and fields
  const order = parts.flatMap((p, pi) => p.graph.nodes.map((n, ni) => ({ n, pi, ni, file: p.file }))).sort((a, b) => weight(b.n) - weight(a.n) || a.pi - b.pi || a.ni - b.ni);
  for (const { n, pi, file } of order) {
    const hit = n.key ? byKey.get(n.key) : undefined;
    if (hit) {
      idMaps[pi]!.set(n.id, hit.node.id);
      joined.get(n.key!)!.push(n.id);
      mergeNode(hit.node, n, hit.file, file, conflicts);
      continue;
    }
    let id = n.id;
    const clash = byId.get(id);
    if (clash) {
      id = `${n.id}_${snake(repoOf(parts[pi]!.graph, file))}`;
      for (let i = 2; byId.has(id); i++) id = `${n.id}_${i}`;
      conflicts.push({ kind: 'id-collision', subject: n.id, values: [{ file: clash.file, value: clash.node.key ?? null }, { file, value: n.key ?? null }], resolution: `renamed the node from ${file} to ${id}` });
    }
    const node: NodeDef = { ...structuredClone(n), id };
    out.nodes.push(node);
    byId.set(id, { node, file });
    if (n.key) { byKey.set(n.key, { node, file }); joined.set(n.key, [n.id]); }
    idMaps[pi]!.set(n.id, id);
  }
  // restore the parts' own node order: by part, then by position in it
  const pos = new Map<string, number>();
  parts.forEach((p, pi) => p.graph.nodes.forEach((n, ni) => { const id = idMaps[pi]!.get(n.id)!; if (!pos.has(id)) pos.set(id, pi * 1e6 + ni); }));
  out.nodes.sort((a, b) => pos.get(a.id)! - pos.get(b.id)!);

  // edges, rewritten to merged ids and de-duplicated
  const edgeAt = new Map<string, EdgeDef>();
  parts.forEach(({ file, graph }, pi) => {
    for (const e of graph.edges ?? []) {
      const from = idMaps[pi]!.get(e.from) ?? e.from, to = idMaps[pi]!.get(e.to) ?? e.to;
      const k = `${from}>${to}>${e.kind}${e.channel ? '#' + e.channel : ''}`;
      const prev = edgeAt.get(k);
      if (!prev) { const ne = { ...structuredClone(e), from, to }; edgeAt.set(k, ne); out.edges.push(ne); continue; }
      for (const ev of e.evidence ?? []) if (!prev.evidence?.some(x => json(x) === json(ev))) (prev.evidence ??= []).push(ev);
      if (e.confidence && prev.confidence && CONF_RANK[e.confidence] > CONF_RANK[prev.confidence]) prev.confidence = e.confidence;
      for (const f of ['label', 'spine', 'channel'] as const) if (e[f] !== undefined && prev[f] !== undefined && json(e[f]) !== json(prev[f]))
        conflicts.push({ kind: 'edge-field', subject: `${from}>${to}`, field: f, values: [{ file, value: e[f] }], resolution: 'kept the first value' });
    }
  });

  out.meta = mergeMeta(parts, idMaps);
  return { graph: out, conflicts, joined: [...joined].filter(([, ids]) => ids.length > 1).map(([key, ids]) => ({ key, ids: [...new Set(ids)], into: byKey.get(key)!.node.id })) };
}

function mergeNode(into: NodeDef, n: NodeDef, intoFile: string, file: string, conflicts: Conflict[]) {
  for (const f of ['type', 'name', 'description', 'group', 'icon', 'copy', 'split_by'] as const) {
    if (n[f] === undefined) continue;
    if (into[f] === undefined) { (into as unknown as Record<string, unknown>)[f] = n[f]; continue; }
    if (json(into[f]) !== json(n[f])) conflicts.push({ kind: 'node-field', subject: into.key ?? into.id, field: f, values: [{ file: intoFile, value: into[f] }, { file, value: n[f] }], resolution: `kept the value from ${intoFile}` });
  }
  if (n.tags) into.tags = { ...n.tags, ...into.tags };
  if (!into.resource && n.resource) into.resource = n.resource;
  for (const ev of n.evidence ?? []) if (!into.evidence?.some(x => json(x) === json(ev))) (into.evidence ??= []).push(ev);
}

function mergeMeta(parts: { file: string; graph: SourceGraph }[], idMaps: Map<string, string>[]): Meta {
  const metas = parts.map(p => p.graph.meta ?? {});
  const meta: Meta = {};
  for (const f of ['title', 'description', 'source', 'as_of'] as const) { const v = metas.find(m => m[f])?.[f]; if (v) meta[f] = v; }
  const notes = [...new Set(metas.flatMap(m => m.notes ?? []))];
  if (notes.length) meta.notes = notes;
  const assumptions = new Map<string, NonNullable<Meta['assumptions']>[number]>();
  metas.forEach((m, pi) => {
    for (const a of m.assumptions ?? []) {
      const affects = a.affects.map(x => { const [f, t] = x.split('>'); return t !== undefined ? `${idMaps[pi]!.get(f!) ?? f}>${idMaps[pi]!.get(t) ?? t}` : x; });
      if (!assumptions.has(a.id)) assumptions.set(a.id, { ...a, affects });
    }
  });
  if (assumptions.size) meta.assumptions = [...assumptions.values()];
  const ex = metas.map(m => m.extraction).filter(x => !!x);
  if (ex.length) {
    const targets = new Map<string, NonNullable<Meta['extraction']>['targets'][number]>();
    for (const e of ex) for (const t of e.targets) if (!targets.has(t.repo)) targets.set(t.repo, t);
    const times = ex.map(e => e.time).filter((t): t is string => !!t).sort();
    meta.extraction = {
      targets: [...targets.values()],
      tools: Object.assign({}, ...ex.map(e => e.tools)),
      ...(times.length ? { time: times[times.length - 1] } : {}),
      coverage: ex.reduce((c, e) => ({ resources_seen: c.resources_seen + e.coverage.resources_seen, resources_mapped: c.resources_mapped + e.coverage.resources_mapped, gaps: c.gaps + e.coverage.gaps }), { resources_seen: 0, resources_mapped: 0, gaps: 0 }),
    };
    const gaps = ex.flatMap(e => e.gaps ?? []);
    if (gaps.length) meta.extraction.gaps = gaps;
  }
  return meta;
}
