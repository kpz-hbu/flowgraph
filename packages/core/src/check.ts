// Step 1 · Check: JSON Schema, semantic checks and extraction rules, each reported with file, line and column.
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import { LineCounter, parseDocument, isMap, isSeq, isScalar, isPair, type Document, type Node as YNode } from 'yaml';
import schema from '../../../schema/flowgraph.schema.json' with { type: 'json' };
import { edgeKey, type NodeDef, type SourceGraph, type When } from './types.ts';
import { matchWhen } from './rules.ts';

export type Severity = 'error' | 'warning';
export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  /** JSON pointer into the graph, e.g. /edges/3/from */
  path: string;
  severity: Severity;
  code: string;
  message: string;
}
export interface CheckResult {
  file: string;
  ok: boolean;
  graph: SourceGraph | null;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

let validator: ReturnType<Ajv2020['compile']> | null = null;
function validate() {
  if (!validator) {
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    validator = ajv.compile(schema);
  }
  return validator;
}

type Seg = string | number;
const pointer = (segs: Seg[]) => (segs.length ? '/' + segs.map(s => String(s).replace(/~/g, '~0').replace(/\//g, '~1')).join('/') : '');
const parsePointer = (p: string): Seg[] =>
  p ? p.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~')).map(s => (/^\d+$/.test(s) ? Number(s) : s)) : [];

/** Finds the YAML node for a path; with key, the position of that key in the map at path. */
function locator(doc: Document, lc: LineCounter) {
  return (segs: Seg[], key?: string): { line: number; column: number } => {
    let node: unknown = doc.contents;
    let best: unknown = node;
    for (const s of segs) {
      if (isMap(node)) {
        const pair = node.items.find(p => isScalar(p.key) && String(p.key.value) === String(s));
        if (!pair) break;
        node = pair.value; best = pair.value ?? pair.key;
      } else if (isSeq(node) && typeof s === 'number') {
        node = node.items[s]; if (!node) break; best = node;
      } else break;
    }
    if (key !== undefined && isMap(best)) {
      const pair = best.items.find(p => isScalar(p.key) && String(p.key.value) === key);
      if (pair && isPair(pair) && pair.key) best = pair.key;
    }
    const range = (best as YNode | null)?.range;
    const off = range ? range[0] : 0;
    const pos = lc.linePos(off);
    return { line: pos.line, column: pos.col };
  };
}

function schemaMessage(e: ErrorObject): { msg: string; key?: string } {
  const p = e.params as Record<string, unknown>;
  switch (e.keyword) {
    case 'required': return { msg: `missing required property '${p.missingProperty}'` };
    case 'additionalProperties': return { msg: `unknown property '${p.additionalProperty}'`, key: String(p.additionalProperty) };
    case 'enum': return { msg: `must be one of: ${(p.allowedValues as unknown[]).join(', ')}` };
    case 'const': return { msg: `must be '${p.allowedValue}'` };
    case 'propertyNames': return { msg: `invalid property name '${p.propertyName}'`, key: String(p.propertyName) };
    default: return { msg: e.message ?? e.keyword };
  }
}

export function checkText(text: string, file: string): CheckResult {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, prettyErrors: false, uniqueKeys: true, merge: false });
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  for (const e of doc.errors) {
    const pos = lc.linePos(e.pos[0]);
    errors.push({ file, line: pos.line, column: pos.col, path: '', severity: 'error', code: 'parse', message: e.message.split('\n')[0] ?? e.message });
  }
  if (errors.length) return { file, ok: false, graph: null, errors, warnings };
  const value = doc.toJS({ maxAliasCount: 100 }) as unknown;
  const at = locator(doc, lc);
  const push = (sev: Severity, code: string, segs: Seg[], message: string, key?: string) => {
    const pos = at(segs, key);
    (sev === 'error' ? errors : warnings).push({ file, ...pos, path: pointer(segs), severity: sev, code, message });
  };

  // JSON Schema
  const v = validate();
  if (!v(value)) {
    const errs = v.errors ?? [];
    // a failed oneOf reports every branch; keep the oneOf itself and drop its branch errors
    const oneOfPaths = new Set(errs.filter(e => e.keyword === 'oneOf').map(e => e.instancePath));
    const seen = new Set<string>();
    for (const e of errs) {
      const underOneOf = [...oneOfPaths].some(p => e.keyword !== 'oneOf' && (e.instancePath === p || e.instancePath.startsWith(p + '/')) && e.schemaPath.includes('oneOf'));
      if (underOneOf) continue;
      const { msg, key } = e.keyword === 'oneOf' ? { msg: 'does not match any allowed form', key: undefined } : schemaMessage(e);
      const id = e.instancePath + '|' + msg;
      if (seen.has(id)) continue;
      seen.add(id);
      push('error', 'schema', parsePointer(e.instancePath), msg, key);
    }
    return { file, ok: false, graph: null, errors: sortDiags(errors), warnings };
  }
  const g = value as SourceGraph;
  semantic(g, push);
  if (g.meta?.extraction || g.meta?.part) extraction(g, push);
  return { file, ok: errors.length === 0, graph: errors.length ? null : g, errors: sortDiags(errors), warnings: sortDiags(warnings) };
}

const sortDiags = (d: Diagnostic[]) => d.sort((a, b) => a.line - b.line || a.column - b.column || a.code.localeCompare(b.code));

type Push = (sev: Severity, code: string, segs: Seg[], message: string, key?: string) => void;

export const isPerUse = (g: SourceGraph, n: NodeDef) => (n.copy ?? g.types[n.type]?.copy) === 'per_use';

function semantic(g: SourceGraph, push: Push) {
  const ids = new Map<string, number>();
  g.nodes.forEach((n, i) => {
    if (ids.has(n.id)) push('error', 'duplicate-id', ['nodes', i, 'id'], `node id '${n.id}' is already used by nodes/${ids.get(n.id)}`);
    else ids.set(n.id, i);
    if (!g.types[n.type]) push('error', 'unknown-type', ['nodes', i, 'type'], `type '${n.type}' is not defined in types`);
    if (n.group && !g.groups.some(x => x.id === n.group)) push('error', 'unknown-group', ['nodes', i, 'group'], `group '${n.group}' is not defined in groups`);
  });
  const gids = new Set<string>();
  g.groups.forEach((gr, i) => {
    if (gids.has(gr.id)) push('error', 'duplicate-id', ['groups', i, 'id'], `group id '${gr.id}' is already used`);
    gids.add(gr.id);
  });
  (g.group_rules ?? []).forEach((r, i) => {
    if (!gids.has(r.group)) push('error', 'unknown-group', ['group_rules', i, 'group'], `group '${r.group}' is not defined in groups`);
  });
  const eids = new Set<string>();
  g.edges.forEach((e, i) => {
    if (e.id !== undefined) {
      if (eids.has(e.id)) push('error', 'duplicate-id', ['edges', i, 'id'], `edge id '${e.id}' is already used`);
      eids.add(e.id);
    }
    if (!ids.has(e.from)) push('error', 'unknown-node', ['edges', i, 'from'], `node '${e.from}' does not exist`);
    if (!ids.has(e.to)) push('error', 'unknown-node', ['edges', i, 'to'], `node '${e.to}' does not exist`);
    if (!g.kinds[e.kind]) push('error', 'unknown-kind', ['edges', i, 'kind'], `kind '${e.kind}' is not defined in kinds`);
  });
  // view references
  const v = g.view;
  if (v?.edge_labels) {
    const modes = v.edge_labels.modes.map(m => m.id);
    if (v.edge_labels.default && !modes.includes(v.edge_labels.default))
      push('error', 'unknown-ref', ['view', 'edge_labels', 'default'], `label mode '${v.edge_labels.default}' is not defined`);
    v.edge_labels.modes.forEach((m, i) => m.parts.forEach((p, j) => (p.kinds ?? []).forEach((k, l) => {
      if (!g.kinds[k]) push('error', 'unknown-kind', ['view', 'edge_labels', 'modes', i, 'parts', j, 'kinds', l], `kind '${k}' is not defined in kinds`);
    })));
  }
  (v?.stats ?? []).forEach((s, i) => { if (!g.types[s.type]) push('error', 'unknown-type', ['view', 'stats', i, 'type'], `type '${s.type}' is not defined in types`); });
  const checkWhen = (w: When | undefined, segs: Seg[]) => {
    if (!w) return;
    for (const [k, val] of Object.entries(w)) {
      const vals = Array.isArray(val) ? val : [val];
      if (k === 'type') vals.forEach(t => { if (!g.types[t]) push('error', 'unknown-type', [...segs, k], `type '${t}' is not defined in types`); });
      if (k === 'group') vals.forEach(t => { if (!gids.has(t)) push('error', 'unknown-group', [...segs, k], `group '${t}' is not defined in groups`); });
    }
  };
  (g.group_rules ?? []).forEach((r, i) => checkWhen(r.when, ['group_rules', i, 'when']));
  (v?.quick_filters ?? []).forEach((f, i) => checkWhen(f.when, ['view', 'quick_filters', i, 'when']));

  const byId = new Map(g.nodes.map(n => [n.id, n]));
  const touching = new Map<string, number[]>();
  g.edges.forEach((e, i) => { for (const id of [e.from, e.to]) { if (!touching.has(id)) touching.set(id, []); touching.get(id)!.push(i); } });

  g.nodes.forEach((n, i) => {
    const es = touching.get(n.id) ?? [];
    if (n.split_by === 'channel') {
      for (const ei of es) if (!g.edges[ei]!.channel)
        push('error', 'split-channel', ['edges', ei], `edge ${edgeKey(g.edges[ei]!)} touches '${n.id}' (split_by: channel) but has no channel`);
    }
    if (!es.length) push('warning', 'isolated-node', ['nodes', i], `node '${n.id}' has no edges`);
    const t = g.types[n.type];
    if (isPerUse(g, n) && !n.split_by) {
      const trig = g.edges.some(e => e.from === n.id && g.kinds[e.kind]?.triggers);
      const spineIn = g.edges.some(e => e.to === n.id && e.spine);
      if (trig && !spineIn) push('warning', 'spine-missing', ['nodes', i], `'${n.id}' is copied per use and triggers a next step, but no edge into it has spine: true, so the trigger starts from the shared node with no input`);
    }
    if (t?.attach === 'owner') {
      const fails = g.edges.filter(e => e.to === n.id && g.kinds[e.kind]?.failure).length;
      if (fails !== 1) push('warning', 'attach-owner', ['nodes', i], `'${n.id}' has type attach: owner but ${fails} inbound failure edges (needs exactly 1); it is drawn as a normal node`);
    }
    if (!n.group && g.group_rules?.length && g.groups.length > 1) {
      const r = (g.group_rules ?? []).find(r => matchWhen(g, n, r.when, undefined));
      if (!r) push('warning', 'no-group', ['nodes', i], `no group rule matches '${n.id}'; it is placed in the first group`);
    }
  });
  g.edges.forEach((e, i) => {
    if (e.channel && !byId.get(e.from)?.split_by && !byId.get(e.to)?.split_by)
      push('warning', 'unused-channel', ['edges', i, 'channel'], `edge ${edgeKey(e)} has a channel but neither end has split_by: channel`);
  });
}

const ACCOUNT_ID = /(^|[^0-9])\d{12}([^0-9]|$)/;

function extraction(g: SourceGraph, push: Push) {
  const ex = g.meta?.extraction;
  if (!ex) push('error', 'extraction-meta', ['meta'], 'an extracted or partial graph needs meta.extraction');
  const repos = new Set((ex?.targets ?? []).map(t => t.repo));
  const assumed = new Set((g.meta?.assumptions ?? []).flatMap(a => a.affects));
  const nodeIds = new Set(g.nodes.map(n => n.id));
  const edgeIds = new Set(g.edges.flatMap(e => [edgeKey(e), ...(e.id ? [e.id] : [])]));
  const checkEvidence = (ev: NodeDef['evidence'], segs: Seg[]) => (ev ?? []).forEach((x, j) => {
    if (ex && !repos.has(x.repo)) push('error', 'extraction-target', [...segs, 'evidence', j, 'repo'], `evidence repo '${x.repo}' is not listed in meta.extraction.targets`);
  });
  g.nodes.forEach((n, i) => {
    if (!n.evidence?.length) push('error', 'extraction-evidence', ['nodes', i], `node '${n.id}' has no evidence`);
    if (n.evidence?.some(x => x.source === 'template') && !n.resource) push('error', 'extraction-resource', ['nodes', i], `node '${n.id}' comes from a template but has no resource`);
    if (n.resource && !n.key) push(g.meta?.part ? 'error' : 'warning', 'extraction-key', ['nodes', i], `node '${n.id}' has a resource but no key, so merge cannot join it`);
    for (const [field, val] of [['name', n.name], ['physical_name', n.resource?.physical_name]] as const)
      if (val && ACCOUNT_ID.test(val)) push('error', 'extraction-account-id', ['nodes', i, ...(field === 'name' ? ['name'] : ['resource', 'physical_name'])], `'${val}' looks like it contains an account id; replace it with <acct>`);
    checkEvidence(n.evidence, ['nodes', i]);
  });
  g.edges.forEach((e, i) => {
    if (!e.evidence?.length) push('error', 'extraction-evidence', ['edges', i], `edge ${edgeKey(e)} has no evidence`);
    if (!e.confidence) push('error', 'extraction-confidence', ['edges', i], `edge ${edgeKey(e)} has no confidence`);
    if (e.confidence === 'assumed' && !assumed.has(edgeKey(e)) && !(e.id && assumed.has(e.id)))
      push('error', 'extraction-assumption', ['edges', i, 'confidence'], `assumed edge ${edgeKey(e)} is not named by any meta.assumptions entry`);
    checkEvidence(e.evidence, ['edges', i]);
  });
  (g.meta?.assumptions ?? []).forEach((a, i) => a.affects.forEach((t, j) => {
    if (!nodeIds.has(t) && !edgeIds.has(t)) push('warning', 'unknown-assumption-target', ['meta', 'assumptions', i, 'affects', j], `'${t}' is neither a node id nor an edge in this graph`);
  }));
}
