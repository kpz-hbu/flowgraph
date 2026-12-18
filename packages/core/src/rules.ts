// `when` matching, shared by group_rules, quick filters and the viewer.
import type { NodeDef, SourceGraph, When } from './types.ts';

/** type, role and group match the node itself; any other key matches its tags. */
export function matchWhen(g: SourceGraph, n: NodeDef, when: When | undefined, group: string | undefined): boolean {
  if (!when) return true;
  for (const [k, v] of Object.entries(when)) {
    const vals = Array.isArray(v) ? v : [v];
    const actual = k === 'type' ? n.type : k === 'role' ? g.types[n.type]?.role : k === 'group' ? group : n.tags?.[k];
    if (actual === undefined || !vals.includes(actual)) return false;
  }
  return true;
}

/** Group of a source node: nodes[].group, else the first matching rule, else the first group. */
export function ruleGroup(g: SourceGraph, n: NodeDef): string {
  if (n.group) return n.group;
  for (const r of g.group_rules ?? []) {
    if (r.when && 'group' in r.when) continue; // a rule cannot depend on the group it assigns
    if (matchWhen(g, n, r.when, undefined)) return r.group;
  }
  return g.groups[0]!.id;
}
