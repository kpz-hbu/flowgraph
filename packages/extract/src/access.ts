// access <template>: per function, IAM grants (inline, roles, SAM policy templates) and environment variables that
// name resources. Values that look like secrets are never copied.
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { catalogue } from './catalogue.ts';
import { asArray, endFromArn, externalEnd, isObj, relPath, Template, type End, type Evidence, type Json, type Obj } from './template.ts';

export interface EnvVar { name: string; line: number; value: string | null; redacted?: true; ref: End | null; evidence: Evidence }
export interface Grant { source: string; actions: string[]; resources: { text: string | null; end: End | null }[]; line: number; evidence: Evidence }
export interface FunctionAccess {
  logical_id: string; id: string; name: string; key: string | null;
  handler: string | null; runtime: string | null;
  /** Code folder relative to the repository root; 'inline' for inline code; null when it is not in the repository. */
  code: string | null;
  /** The template's code path when it is not in the repository (often uncommitted build output); --code-map can map it. */
  code_uri?: string;
  /** The --code-map rule that gave `code`. */
  code_mapped_from?: string;
  role?: string;
  env: EnvVar[];
  grants: Grant[];
}
export interface AccessReport { template: string; repo: string; commit?: string; stack?: string; functions: FunctionAccess[] }

const SECRET_NAME = new RegExp(catalogue.secret_names, 'i');
function entropy(s: string) {
  const f = new Map<string, number>();
  for (const c of s) f.set(c, (f.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of f.values()) { const p = n / s.length; h -= p * Math.log2(p); }
  return h;
}
/** Rule 6: never copy environment variable values that look like secrets. */
export const looksSecret = (name: string, value: string) =>
  SECRET_NAME.test(name) || (value.length >= 24 && !/[<\s]/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value) && entropy(value) > 4);

// --code-map build/<x>/dist=code/<x>/src (with * for <x>): a missing code path matching the left side is read from the right.
export interface CodeMap { from: string; to: string }
export function parseCodeMap(rules: string[]): CodeMap[] {
  return rules.map(r => {
    const i = r.indexOf('=');
    if (i <= 0) throw new Error(`--code-map ${r}: expected <from>=<to>, e.g. build/*/dist=code/*/src`);
    return { from: r.slice(0, i).replace(/^\.\//, '').replace(/\/$/, ''), to: r.slice(i + 1).replace(/^\.\//, '').replace(/\/$/, '') };
  });
}

export function access(t: Template, opts: { codeMap?: CodeMap[] } = {}): AccessReport {
  const functions: FunctionAccess[] = [];
  for (const [id, r] of Object.entries(t.resources)) {
    if (r.Type !== 'AWS::Lambda::Function' && r.Type !== 'AWS::Serverless::Function') continue;
    const p = t.props(id);
    const end = t.endFor(id);
    const f: FunctionAccess = {
      logical_id: id, id: t.nodeId(id), name: end.name, key: end.key ?? null,
      handler: t.str(p.Handler) ?? null, runtime: t.str(p.Runtime) ?? null, ...codeDir(t, id, r, opts.codeMap ?? []),
      env: [], grants: [],
    };
    const vars = isObj(p.Environment) && isObj(p.Environment.Variables) ? p.Environment.Variables : {};
    for (const [name, raw] of Object.entries(vars)) {
      const line = t.line(vars, name);
      const ref = t.refOf(raw);
      const value = t.str(raw) ?? null;
      const secret = value !== null && looksSecret(name, value);
      f.env.push({ name, line, value: secret ? null : value, ...(secret ? { redacted: true as const } : {}), ref, evidence: secret ? { ...t.evidence(line), quote: `${name}: <redacted>` } : t.evidence(line) });
    }
    if (r.Type === 'AWS::Serverless::Function') for (const pol of asArray(p.Policies)) f.grants.push(...policyGrants(t, pol, t.line(pol) ?? t.line(p, 'Policies')));
    const role = t.refOf(p.Role);
    const imported = isObj(p.Role) && 'Fn::ImportValue' in p.Role ? t.importedRole(t.str(p.Role['Fn::ImportValue']) ?? '') : null;
    if (role?.logical_id && t.typeOf(role.logical_id) === 'AWS::IAM::Role') { f.role = role.logical_id; f.grants.push(...roleGrants(t, role.logical_id)); }
    else if (imported) {
      // the role is defined and exported by another repository: its grants, with evidence there, and their resources resolved here
      f.role = `${imported.repo}:${imported.logical_id}`;
      f.grants.push(...imported.grants.map(g => ({ ...g, source: `imported-role:${imported.repo}/${imported.logical_id}`, resources: g.resources.map(r => !r.text?.includes('<import:') ? r : { text: t.resolveImports(r.text), end: t.importEnd(r.text) ?? r.end }) })));
    }
    else if (p.Role !== undefined && !role?.logical_id) f.role = t.str(p.Role) ?? 'unknown';
    functions.push(f);
  }
  return { template: t.path, repo: t.repo.repo, ...(t.repo.commit ? { commit: t.repo.commit } : {}), stack: t.stack, functions };
}

function codeDir(t: Template, id: string, r: Obj, map: CodeMap[]): Pick<FunctionAccess, 'code' | 'code_uri' | 'code_mapped_from'> {
  const p = t.props(id);
  if (p.InlineCode !== undefined || (isObj(p.Code) && p.Code.ZipFile !== undefined)) return { code: 'inline' };
  const meta = isObj(r.Metadata) ? r.Metadata : {};
  const local = typeof meta['aws:asset:path'] === 'string' ? meta['aws:asset:path'] : typeof p.CodeUri === 'string' ? p.CodeUri : typeof p.Code === 'string' ? p.Code : undefined;
  if (local === undefined) return { code: null };
  const abs = resolve(dirname(t.abs), local);
  if (existsSync(abs)) return { code: relPath(t.repo, abs) };
  const rel = relPath(t.repo, abs);
  for (const m of map) {
    const re = new RegExp('^' + m.from.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('([^/]+)') + '$');
    const hit = re.exec(rel);
    if (!hit) continue;
    let k = 1;
    const mapped = m.to.replace(/\*/g, () => hit[k++] ?? '');
    if (existsSync(resolve(t.repo.root, mapped))) return { code: mapped, code_uri: rel, code_mapped_from: `${m.from}=${m.to}` };
  }
  return { code: null, code_uri: rel };
}

function resourceEnd(t: Template, v: Json | undefined, type: string | null): { text: string | null; end: End | null } {
  const text = t.str(v) ?? null;
  let end = t.refOf(v);
  if (!end && text && text !== '*' && type && !text.startsWith('arn:')) end = externalEnd(type, text);
  if (!end && text?.startsWith('arn:')) end = endFromArn(text);
  return { text, end };
}

function statements(t: Template, doc: Json | undefined, source: string): Grant[] {
  if (!isObj(doc)) return [];
  return asArray(doc.Statement).flatMap(s => {
    if (!isObj(s) || (s.Effect !== undefined && t.str(s.Effect) !== 'Allow')) return [];
    const line = t.line(s);
    return [{ source, actions: asArray(s.Action).map(a => t.str(a) ?? '').filter(Boolean), resources: asArray(s.Resource).map(x => resourceEnd(t, x, null)), line, evidence: t.evidence(line) }];
  });
}

function policyGrants(t: Template, pol: Json, line: number): Grant[] {
  if (typeof pol === 'string') return [{ source: `managed:${pol}`, actions: [], resources: [], line, evidence: t.evidence(line) }];
  if (!isObj(pol)) return [];
  if ('Statement' in pol) return statements(t, pol, 'inline');
  return Object.entries(pol).flatMap(([name, args]) => {
    const spec = catalogue.policy_templates[name];
    const l = t.line(pol, name);
    const params = isObj(args) ? Object.entries(args) : [];
    const resources = spec ? params.filter(([k]) => k === spec.param).map(([, v]) => resourceEnd(t, v, spec.type)) : params.map(([, v]) => resourceEnd(t, v, null));
    return [{ source: `policy-template:${name}`, actions: spec?.actions ?? [], resources, line: l, evidence: t.evidence(l) }];
  });
}

export function roleGrants(t: Template, role: string): Grant[] {
  const out: Grant[] = [];
  const rp = t.props(role);
  for (const pol of asArray(rp.Policies)) if (isObj(pol)) out.push(...statements(t, pol.PolicyDocument, `role:${role}`));
  for (const [id, r] of Object.entries(t.resources)) {
    if (r.Type !== 'AWS::IAM::Policy' && r.Type !== 'AWS::IAM::ManagedPolicy') continue;
    const p = t.props(id);
    if (asArray(p.Roles).some(x => t.refOf(x)?.logical_id === role)) out.push(...statements(t, p.PolicyDocument, `policy:${id}`));
  }
  return out;
}
