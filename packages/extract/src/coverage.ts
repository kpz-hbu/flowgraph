// coverage <graph> <scan.json…>: template resources missing from the graph, each with the reason it is missing.
import { join, resolve } from 'node:path';
import type { SourceGraph } from '@flowgraph/core';
import { catalogue } from './catalogue.ts';
import type { ScanReport } from './scan.ts';
import { Template } from './template.ts';

export type Status = 'mapped' | 'ignored' | 'gap' | 'unexplained';
export interface CoverageItem { repo: string; path: string; logical_id?: string; type?: string; status: Status; node?: string; reason?: string }
export interface CoverageReport {
  ok: boolean;
  /** Resources that are not of an ignored type. */
  resources_seen: number;
  resources_mapped: number;
  gaps: number;
  ignored: number;
  unexplained: CoverageItem[];
  /** meta.extraction.coverage as written in the graph, and whether it matches these counts. */
  declared?: { resources_seen: number; resources_mapped: number; gaps: number };
  counts_match?: boolean;
  /** What to do when the graph's coverage counts are missing or stale. ok does not depend on them: it is about unexplained resources only. */
  next?: string;
  /** The same counts per repository, to copy into each partial file's meta.extraction.coverage. */
  by_repo: Record<string, Counts>;
  items: CoverageItem[];
}

export interface Counts { resources_seen: number; resources_mapped: number; gaps: number }
/** resources_seen: template resources of a type that is not ignored (SAM's implicit APIs included); gaps: gap items, unsupported files included. */
const counts = (items: CoverageItem[]): Counts => ({
  resources_seen: items.filter(i => i.logical_id && i.status !== 'ignored').length,
  resources_mapped: items.filter(i => i.status === 'mapped').length,
  gaps: items.filter(i => i.status === 'gap').length,
});

export function coverage(g: SourceGraph, scans: ScanReport[]): CoverageReport {
  const items: CoverageItem[] = [];
  const gaps = g.meta?.extraction?.gaps ?? [];
  const gapFor = (repo: string, path: string, id?: string) => gaps.find(x => (!x.repo || x.repo === repo) && (!x.path || x.path === path) && (id ? x.resource === id : !x.resource && x.path === path));
  for (const s of scans) {
    const root = resolve(s.root);
    for (const f of s.files) {
      if (f.format === 'unsupported') {
        const gap = gapFor(s.repo, f.path);
        items.push({ repo: s.repo, path: f.path, status: gap ? 'gap' : 'unexplained', reason: gap?.text ?? f.reason });
        continue;
      }
      if (f.format !== 'sam' && f.format !== 'cloudformation') continue;
      const t = new Template(join(root, f.path), { root, repo: s.repo, commit: s.commit });
      const ids = [...Object.keys(t.resources), ...t.implicit.keys()];
      for (const id of ids) {
        const type = t.typeOf(id) ?? '';
        const base = { repo: s.repo, path: f.path, logical_id: id, type };
        const ignored = catalogue.ignored[type];
        if (ignored) { items.push({ ...base, status: 'ignored', reason: ignored }); continue; }
        const key = t.key(id);
        const node = g.nodes.find(n => (n.resource?.logical_id === id && n.resource.type === type && (n.resource.stack === t.stack || n.evidence?.some(e => e.repo === s.repo && e.path === f.path))) || (key && n.key === key));
        if (node) { items.push({ ...base, status: 'mapped', node: node.id }); continue; }
        const gap = gapFor(s.repo, f.path, id);
        items.push({ ...base, status: gap ? 'gap' : 'unexplained', reason: gap?.text ?? (t.nodeType(id) ? 'not in the graph' : `type ${type} is not in the catalogue; map it to a node or list it as a gap`) });
      }
    }
  }
  const { resources_seen: seen, resources_mapped: mapped, gaps: gapCount } = counts(items);
  const by_repo: Record<string, Counts> = {};
  for (const r of [...new Set(items.map(i => i.repo))]) by_repo[r] = counts(items.filter(i => i.repo === r));
  const declared = g.meta?.extraction?.coverage;
  const unexplained = items.filter(i => i.status === 'unexplained');
  const match = declared ? declared.resources_seen === seen && declared.resources_mapped === mapped && declared.gaps === gapCount : undefined;
  const next = match ? undefined
    : `meta.extraction.coverage ${declared ? 'differs from these counts' : 'is missing'}: copy by_repo[<repo>] into each partial file's meta.extraction.coverage, merge again and rerun coverage`;
  return {
    ok: unexplained.length === 0,
    resources_seen: seen, resources_mapped: mapped, gaps: gapCount, ignored: items.filter(i => i.status === 'ignored').length, unexplained,
    ...(declared ? { declared, counts_match: match } : {}),
    ...(next ? { next } : {}),
    by_repo,
    items,
  };
}
