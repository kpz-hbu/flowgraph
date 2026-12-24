// CloudFormation and SAM templates: parsing with line numbers, short-form intrinsics, and rendering values to text.
// Nothing here runs target code; templates are read as data.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isAlias, isMap, isPair, isScalar, isSeq, LineCounter, parseDocument, type Node as YNode } from 'yaml';
import { catalogue } from './catalogue.ts';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = { [k: string]: Json };

export interface Repo { root: string; repo: string; commit?: string }

/** Where a value came from: line of an object or array, and lines of the keys inside an object. */
class Lines {
  private node = new WeakMap<object, number>();
  private keys = new WeakMap<object, Map<string, number>>();
  set(o: object, line: number) { this.node.set(o, line); }
  setKey(o: object, k: string, line: number) { let m = this.keys.get(o); if (!m) this.keys.set(o, (m = new Map())); m.set(k, line); }
  of(o: unknown, key?: string): number | undefined {
    if (!o || typeof o !== 'object') return undefined;
    return (key !== undefined ? this.keys.get(o)?.get(key) : undefined) ?? this.node.get(o);
  }
}

/** Reads a YAML or JSON document; short-form tags (!Ref, !GetAtt, !Sub …) become their long form. */
export function parseLines(text: string, file: string): { doc: Json; lines: Lines; errors: string[] } {
  const lc = new LineCounter();
  const d = parseDocument(text, { lineCounter: lc, uniqueKeys: false, strict: false });
  const errors = d.errors.map(e => `${file}:${e.linePos?.[0]?.line ?? 0}: ${e.message.split('\n')[0]}`);
  const lines = new Lines();
  const lineAt = (n: YNode | null | undefined) => (n?.range ? lc.linePos(n.range[0]).line : undefined);
  const conv = (n: unknown): Json => {
    if (n == null) return null;
    if (isAlias(n)) return conv(n.resolve(d));
    let v: Json;
    if (isScalar(n)) v = n.value as Json;
    else if (isSeq(n)) {
      const arr: Json[] = n.items.map(conv);
      const l = lineAt(n);
      if (l) lines.set(arr, l);
      v = arr;
    } else if (isMap(n)) {
      const o: Obj = {};
      for (const p of n.items) {
        if (!isPair(p)) continue;
        const k = String(isScalar(p.key) ? p.key.value : p.key);
        o[k] = conv(p.value);
        const kl = lineAt(p.key as YNode);
        if (kl) lines.setKey(o, k, kl);
      }
      const l = lineAt(n);
      if (l) lines.set(o, l);
      v = o;
    } else return null;
    const tag = (n as { tag?: string }).tag;
    if (tag && tag.startsWith('!')) {
      const name = tag.slice(1);
      let w: Obj;
      if (name === 'Ref') w = { Ref: v };
      else if (name === 'Condition') w = { Condition: v };
      else if (name === 'GetAtt' && typeof v === 'string') { const i = v.indexOf('.'); w = { 'Fn::GetAtt': [v.slice(0, i), v.slice(i + 1)] }; }
      else w = { ['Fn::' + name]: v };
      const l = lineAt(n as YNode);
      if (l) lines.set(w, l);
      return w;
    }
    return v;
  };
  return { doc: conv(d.contents), lines, errors };
}

export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const asArray = (v: Json | undefined): Json[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
/** snake_case id from a logical id or a name: rule 5, so a rerun gives the same ids. */
export const snake = (s: string) => s.replace(/<([^>]+)>/g, '$1').replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
  .replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase().replace(/^(\d)/, 'n$1') || 'node';

const GIT_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** Reads HEAD's commit from .git files without running git. */
export function gitHead(root: string): string | undefined {
  let git = join(root, '.git');
  try {
    if (statSync(git).isFile()) { const m = /gitdir:\s*(.+)/.exec(readFileSync(git, 'utf8')); if (!m) return undefined; git = resolve(root, m[1]!.trim()); }
    const head = readFileSync(join(git, 'HEAD'), 'utf8').trim();
    if (GIT_SHA.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    if (!ref) return undefined;
    if (existsSync(join(git, ref))) return readFileSync(join(git, ref), 'utf8').trim();
    const packed = existsSync(join(git, 'packed-refs')) ? readFileSync(join(git, 'packed-refs'), 'utf8') : '';
    return packed.split('\n').find(l => l.endsWith(' ' + ref))?.split(' ')[0];
  } catch { return undefined; }
}

/** The repository a path belongs to: --root, else the nearest folder with .git, else the file's folder. */
export function repoFor(path: string, flags: { root?: string; repo?: string; commit?: string } = {}): Repo {
  let root = flags.root ? resolve(flags.root) : undefined;
  if (!root) {
    let d = resolve(path);
    if (!existsSync(d) || !statSync(d).isDirectory()) d = dirname(d);
    for (let c = d; ; c = dirname(c)) { if (existsSync(join(c, '.git'))) { root = c; break; } if (dirname(c) === c) break; }
    root ??= statSync(resolve(path)).isDirectory() ? resolve(path) : dirname(resolve(path));
  }
  return { root, repo: flags.repo ?? basename(root), commit: flags.commit ?? gitHead(root) };
}
export const relPath = (repo: Repo, abs: string) => relative(repo.root, abs).split(sep).join('/') || '.';

export interface Evidence { repo: string; commit?: string; path: string; line: number; source: 'template' | 'code' | 'config' | 'docs'; quote: string }

/** A reference from one value to something a template or ARN names. */
/** An export another repository's template declares (from its `resources` output), used to resolve Fn::ImportValue. */
export interface ExportEntry {
  /** As `resources` prints it, with `<stack>` for the exporting stack's name. */
  name: string; repo: string;
  id: string; key: string; type: string | null; resource: NodeResource; node_name: string;
  /** For an exported IAM role: its logical id and grants, as `resources` prints them. */
  role?: { logical_id: string; grants: import('./access.ts').Grant[] };
}

/**
 * The export an import names. `<stack>` matches any stack name; when several exports match, the one whose repository
 * name starts the import wins; when that is still ambiguous, the import stays unresolved.
 */
export function resolveExport(table: ExportEntry[], name: string): { id: string; name: string; type: string | null; key: string; resource: NodeResource } | null {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hits = table.filter(e => !e.role && new RegExp('^' + e.name.split('<stack>').map(esc).join('.+') + '$').test(name));
  const pick = hits.length === 1 ? hits : hits.filter(e => name.startsWith(e.repo + '-'));
  const keys = new Set(pick.map(e => e.key));
  if (keys.size !== 1) return null;
  const e = pick[0]!;
  return { id: e.id, name: e.node_name, type: e.type, key: e.key, resource: e.resource };
}

export interface End {
  /** Suggested node id (snake_case of the logical id, or of the name). */
  id: string;
  name: string;
  type: string | null;
  logical_id?: string;
  key?: string;
  /** Not defined in this template: found by ARN, name, import or as an outside system. */
  external?: boolean;
  import?: string;
  pattern?: boolean;
  /** For an endpoint this template does not define: the node's resource, when known better than from the key. */
  resource?: NodeResource;
  /** The line that names the endpoint, for its node's evidence. */
  line?: number;
}

export interface NodeResource { provider: string; type: string; stack?: string; logical_id?: string; physical_name?: string }
/** A node ready to write, for an endpoint the template refers to but does not define. */
export interface ExternalNode { id: string; type: string | null; name: string; key: string; resource: NodeResource; evidence: Evidence[] }

export class Template {
  readonly abs: string;
  readonly path: string;
  readonly repo: Repo;
  readonly text: string[];
  readonly doc: Obj;
  readonly lines: Lines;
  readonly errors: string[];
  readonly sam: boolean;
  readonly resources: Record<string, Obj>;
  readonly parameters: Obj;
  readonly stack: string;
  /** Resources SAM creates without a template entry (ServerlessRestApi, ServerlessHttpApi). */
  readonly implicit = new Map<string, { type: string; line: number }>();
  private names = new Map<string, string | null>();
  private dlqTargets: Set<string> | null = null;

  private envNames: RegExp | null;
  private exportTable: ExportEntry[];
  /** Node ids given to resolved imports, so two resources with the same id in different repositories stay apart. */
  private importIds = new Map<string, string>();

  constructor(file: string, repo?: Repo, opts: { stack?: string; env?: string[]; exports?: ExportEntry[] } = {}) {
    this.exportTable = opts.exports ?? [];
    const envs = (opts.env ?? []).filter(Boolean).map(e => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    this.envNames = envs.length ? new RegExp(`(?<![A-Za-z0-9])(?:${envs.join('|')})(?![A-Za-z0-9])`, 'g') : null;
    this.abs = resolve(file);
    this.repo = repo ?? repoFor(file);
    this.path = relPath(this.repo, this.abs);
    const src = readFileSync(this.abs, 'utf8');
    this.text = src.split(/\r?\n/);
    const p = parseLines(src, this.path);
    this.errors = p.errors;
    this.lines = p.lines;
    this.doc = isObj(p.doc) ? p.doc : {};
    const tr = asArray(this.doc.Transform);
    this.sam = tr.some(t => typeof t === 'string' && t.startsWith('AWS::Serverless'));
    this.resources = {};
    for (const [id, r] of Object.entries(isObj(this.doc.Resources) ? this.doc.Resources : {})) if (isObj(r)) this.resources[id] = r;
    this.parameters = isObj(this.doc.Parameters) ? this.doc.Parameters : {};
    if (this.sam) this.applyGlobals();
    this.stack = opts.stack ?? samStack(this.abs, this.repo) ?? defaultStack(this);
    if (this.sam) this.findImplicit();
  }

  private importId(id: string, key: string): string {
    const taken = (c: string) => [...this.importIds].some(([k, v]) => v === c && k !== key) || Object.keys(this.resources).some(r => this.nodeId(r) === c);
    if (this.importIds.has(key)) return this.importIds.get(key)!;
    let c = id;
    if (taken(c)) c = snake(key.split(':').pop()!);
    for (let i = 2; taken(c); i++) c = `${snake(key.split(':').pop()!)}_${i}`;
    this.importIds.set(key, c);
    return c;
  }

  /** An IAM role another repository exports under this import name, with its grants. */
  importedRole(name: string): { repo: string; logical_id: string; grants: import('./access.ts').Grant[] } | null {
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hits = this.exportTable.filter(e => e.role && new RegExp('^' + e.name.split('<stack>').map(esc).join('.+') + '$').test(name));
    const pick = hits.length === 1 ? hits : hits.filter(e => name.startsWith(e.repo + '-'));
    if (pick.length !== 1) return null;
    return { repo: pick[0]!.repo, logical_id: pick[0]!.role!.logical_id, grants: pick[0]!.role!.grants };
  }

  /** The resource an `<import:name>` in text (as another template wrote it) names, when the export is known. */
  importEnd(text: string): End | null {
    const m = /<import:((?:[^<>]|<[^<>]*>)+)>/.exec(text);
    const x = m ? resolveExport(this.exportTable, m[1]!) : null;
    return x ? { id: this.importId(x.id, x.key), name: x.name, type: x.type, key: x.key, import: m![1]!, external: true, resource: x.resource } : null;
  }

  /** `<import:name>` in text, as another template wrote it, replaced by the physical name of the export when it is known. */
  resolveImports(text: string): string {
    return text.replace(/<import:((?:[^<>]|<[^<>]*>)+)>/g, (m, n: string) => resolveExport(this.exportTable, n)?.resource.physical_name ?? m);
  }

  /** Rule 6: account ids become <acct>; the environment names given with --env become <env>. */
  scrub(s: string): string {
    const t = scrubText(s);
    return this.envNames ? t.replace(this.envNames, '<env>') : t;
  }

  line(o: unknown, key?: string): number { return this.lines.of(o, key) ?? 1; }
  props(id: string): Obj { const p = this.resources[id]?.Properties; return isObj(p) ? p : {}; }
  typeOf(id: string): string | undefined { const t = this.resources[id]?.Type; return typeof t === 'string' ? t : this.implicit.get(id)?.type; }
  resourceLine(id: string): number { return this.lines.of(this.doc.Resources, id) ?? this.implicit.get(id)?.line ?? 1; }

  evidence(line: number, source: Evidence['source'] = 'template'): Evidence {
    return evidenceAt(this.repo, this.path, this.text, line, source, s => this.scrub(s));
  }

  /** SAM Globals: Function, Api, HttpApi, SimpleTable and StateMachine defaults, merged into each resource. */
  private applyGlobals() {
    const g = isObj(this.doc.Globals) ? this.doc.Globals : {};
    const map: Record<string, string> = { Function: 'AWS::Serverless::Function', Api: 'AWS::Serverless::Api', HttpApi: 'AWS::Serverless::HttpApi', SimpleTable: 'AWS::Serverless::SimpleTable', StateMachine: 'AWS::Serverless::StateMachine' };
    for (const [section, type] of Object.entries(map)) {
      const defaults = g[section];
      if (!isObj(defaults)) continue;
      for (const r of Object.values(this.resources)) {
        if (r.Type !== type) continue;
        const props = isObj(r.Properties) ? r.Properties : (r.Properties = {});
        for (const [k, v] of Object.entries(defaults)) {
          if (!(k in props)) props[k] = v;
          else if (k === 'Environment' && isObj(v) && isObj(props[k]) && isObj(v.Variables)) {
            const own = props[k] as Obj;
            const vars: Obj = { ...v.Variables, ...(isObj(own.Variables) ? own.Variables : {}) };
            const merged: Obj = { ...own, Variables: vars };
            // keep the line of each variable where it was written
            for (const src of [v.Variables, own.Variables]) if (isObj(src)) for (const key of Object.keys(src)) { const l = this.lines.of(src, key); if (l) this.lines.setKey(vars, key, l); }
            props[k] = merged;
          }
        }
      }
    }
  }

  private findImplicit() {
    for (const r of Object.values(this.resources)) {
      if (r.Type !== 'AWS::Serverless::Function' && r.Type !== 'AWS::Serverless::StateMachine') continue;
      const events = isObj(r.Properties) && isObj(r.Properties.Events) ? r.Properties.Events : {};
      for (const ev of Object.values(events)) {
        if (!isObj(ev) || typeof ev.Type !== 'string') continue;
        const spec = catalogue.sam_events[ev.Type];
        if (!spec?.implicit) continue;
        const p = isObj(ev.Properties) ? ev.Properties : {};
        if (p[spec.property!] == null && !this.resources[spec.implicit] && !this.implicit.has(spec.implicit))
          this.implicit.set(spec.implicit, { type: spec.implicit_type!, line: this.line(ev) });
      }
    }
  }

  // ---------- values ----------

  /** A template value as text. Parameters named like an environment become <env>, account ids <acct>. */
  str(v: Json | undefined, depth = 0): string | undefined {
    if (v == null || depth > 20) return undefined;
    if (typeof v === 'string') return this.scrub(v);
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return undefined;
    const [fn, arg] = Object.entries(v)[0] ?? [];
    if (Object.keys(v).length !== 1 || !fn) return undefined;
    switch (fn) {
      case 'Ref': return typeof arg === 'string' ? this.refText(arg) : undefined;
      case 'Fn::GetAtt': { const [r, a] = getAtt(arg); return r ? this.attText(r, a) : undefined; }
      case 'Fn::Sub': {
        const [tpl, vars] = Array.isArray(arg) ? [arg[0], isObj(arg[1]) ? arg[1] : {}] : [arg, {}];
        if (typeof tpl !== 'string') return undefined;
        return this.scrub(tpl.replace(/\$\{([^}]+)\}/g, (_m, name: string) => {
          if (name.startsWith('!')) return '${' + name.slice(1) + '}';
          if (name in vars) return this.str(vars[name], depth + 1) ?? `<${name}>`;
          if (name.includes('.') && !name.startsWith('AWS::')) { const i = name.indexOf('.'); return this.attText(name.slice(0, i), name.slice(i + 1)); }
          return this.refText(name);
        }));
      }
      case 'Fn::Join': {
        if (!Array.isArray(arg)) return undefined;
        const items = Array.isArray(arg[1]) ? arg[1] : [];
        const parts = items.map(x => this.str(x, depth + 1));
        return parts.every(p => p !== undefined) ? (parts as string[]).join(typeof arg[0] === 'string' ? arg[0] : '') : undefined;
      }
      case 'Fn::Select': {
        if (!Array.isArray(arg)) return undefined;
        const i = Number(this.str(arg[0], depth + 1));
        const list = Array.isArray(arg[1]) ? arg[1] : arg[1] === undefined ? undefined : this.splitList(arg[1], depth);
        return Array.isArray(list) && Number.isInteger(i) ? this.str(list[i], depth + 1) : undefined;
      }
      case 'Fn::If': return Array.isArray(arg) ? this.str(arg[1], depth + 1) : undefined; // first branch; see DECISIONS
      case 'Fn::ImportValue': {
        const n = this.str(arg, depth + 1);
        if (!n) return undefined;
        // an export of a known table, queue … renders as its physical name, so ARNs and names built from it resolve
        const x = resolveExport(this.exportTable, n);
        return x?.resource.physical_name ?? `<import:${n}>`;
      }
      case 'Fn::FindInMap': {
        if (!Array.isArray(arg)) return undefined;
        const [m, a, b] = arg.map(x => this.str(x, depth + 1));
        const maps = isObj(this.doc.Mappings) ? this.doc.Mappings : {};
        const hit = m && a && b && isObj(maps[m]) && isObj((maps[m] as Obj)[a]) ? ((maps[m] as Obj)[a] as Obj)[b] : undefined;
        return hit !== undefined ? this.str(hit, depth + 1) : `<${m ?? 'map'}>`;
      }
      case 'Fn::Base64': return this.str(arg, depth + 1);
      default: return undefined;
    }
  }
  private splitList(v: Json, depth: number): Json[] | undefined {
    if (isObj(v) && Array.isArray(v['Fn::Split'])) { const [d, s] = v['Fn::Split']; const t = this.str(s, depth + 1); return typeof d === 'string' && t !== undefined ? t.split(d) : undefined; }
    return undefined;
  }
  private refText(name: string): string {
    const pseudo = catalogue.env_placeholders.pseudo[name];
    if (pseudo !== undefined) return pseudo;
    if (this.resources[name] || this.implicit.has(name)) return this.physicalName(name) ?? `<${name}>`;
    const p = this.parameters[name];
    if (p !== undefined) {
      if (ENV_PARAM.test(name)) return '<env>';
      const def = isObj(p) ? p.Default : undefined;
      return def !== undefined && def !== null && typeof def !== 'object' ? this.scrub(String(def)) : `<${name}>`;
    }
    return `<${name}>`;
  }
  private attText(res: string, att: string): string {
    const name = this.physicalName(res);
    const t = this.typeOf(res) ?? '';
    if (att === 'Arn' && name) {
      const svc = ARN_SERVICE[t];
      if (svc) return svc(name);
    }
    if (['QueueName', 'TopicName', 'Name'].includes(att) && name) return name;
    return `<${res}.${att}>`;
  }

  /** Physical name from the resource's name property; null when CloudFormation generates it. */
  physicalName(id: string): string | null {
    if (this.names.has(id)) return this.names.get(id)!;
    this.names.set(id, null); // guards cycles
    const t = this.typeOf(id);
    const props = this.props(id);
    // catalogue types name their property; other AWS::X::Y types usually use Name or YName
    const prop = t ? catalogue.resources[t]?.name ?? ['Name', `${t.split('::')[2]}Name`].find(k => props[k] !== undefined) : undefined;
    const v = prop ? props[prop] : undefined;
    const name = v === undefined ? null : this.str(v) ?? null;
    this.names.set(id, name);
    return name;
  }

  /** The node type the catalogue gives a resource; null for types it does not map. */
  nodeType(id: string): string | null {
    const t = this.typeOf(id);
    const c = t ? catalogue.resources[t] : undefined;
    if (!c) return null;
    if (c.dead_letter_type && this.deadLetterTargets().has(id)) return c.dead_letter_type;
    return c.type;
  }

  /** Provider-wide identity; merge joins nodes by it. Types outside the catalogue get aws:<service>:<type>:<name>. */
  key(id: string): string | null {
    const t = this.typeOf(id);
    if (!t || catalogue.ignored[t]) return null;
    const c = catalogue.resources[t];
    const m = /^AWS::(\w+)::(\w+)$/.exec(t);
    const pattern = c?.key ?? (m ? `aws:${m[1]!.toLowerCase()}:${m[2]!.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}:{name}` : null);
    return pattern ? pattern.replace('{name}', this.physicalName(id) ?? `${this.stack}/${id}`) : null;
  }

  /** Resources that a DLQ setting, redrive policy or on-failure destination points at. */
  deadLetterTargets(): Set<string> {
    if (this.dlqTargets) return this.dlqTargets;
    const out = new Set<string>();
    this.dlqTargets = out; // filled below; a reentrant call sees the set being built
    const add = (v: Json | undefined) => { const r = this.refOf(v); if (r?.logical_id) out.add(r.logical_id); };
    const onFailure = (dc: Json | undefined) => { if (isObj(dc) && isObj(dc.OnFailure)) add(dc.OnFailure.Destination); };
    for (const [id, r] of Object.entries(this.resources)) {
      const p = this.props(id);
      switch (r.Type) {
        case 'AWS::Lambda::Function': if (isObj(p.DeadLetterConfig)) add(p.DeadLetterConfig.TargetArn); break;
        case 'AWS::Serverless::Function': {
          if (isObj(p.DeadLetterQueue)) add(p.DeadLetterQueue.TargetArn);
          if (isObj(p.EventInvokeConfig)) onFailure(p.EventInvokeConfig.DestinationConfig);
          for (const ev of Object.values(isObj(p.Events) ? p.Events : {})) if (isObj(ev) && isObj(ev.Properties)) { onFailure(ev.Properties.DestinationConfig); if (isObj(ev.Properties.DeadLetterConfig)) add(ev.Properties.DeadLetterConfig.Arn); }
          break;
        }
        case 'AWS::SQS::Queue': { const rp = typeof p.RedrivePolicy === 'string' ? safeJson(p.RedrivePolicy) : p.RedrivePolicy; if (isObj(rp)) add(rp.deadLetterTargetArn); break; }
        case 'AWS::SNS::Subscription': if (isObj(p.RedrivePolicy)) add(p.RedrivePolicy.deadLetterTargetArn); break;
        case 'AWS::Lambda::EventSourceMapping': case 'AWS::Lambda::EventInvokeConfig': onFailure(p.DestinationConfig); break;
        case 'AWS::Events::Rule': for (const t of asArray(p.Targets)) if (isObj(t) && isObj(t.DeadLetterConfig)) add(t.DeadLetterConfig.Arn); break;
        case 'AWS::Scheduler::Schedule': if (isObj(p.Target) && isObj(p.Target.DeadLetterConfig)) add(p.Target.DeadLetterConfig.Arn); break;
      }
    }
    return out;
  }

  /** The resource a value refers to: !Ref, !GetAtt, a ${Res…} in !Sub, an ARN, a queue URL, an import, or a physical name. */
  refOf(v: Json | undefined, depth = 0): End | null {
    if (v == null || depth > 10) return null;
    if (isObj(v)) {
      if (typeof v.Ref === 'string') return this.resources[v.Ref] || this.implicit.has(v.Ref) ? this.endFor(v.Ref) : this.refByText(this.str(v));
      if ('Fn::GetAtt' in v) { const [r] = getAtt(v['Fn::GetAtt']); return r && (this.resources[r] || this.implicit.has(r)) ? this.endFor(r) : null; }
      if ('Fn::If' in v && Array.isArray(v['Fn::If'])) return this.refOf(v['Fn::If'][1], depth + 1);
      if ('Fn::ImportValue' in v) {
        const n = this.str(v['Fn::ImportValue']);
        if (!n) return null;
        const x = resolveExport(this.exportTable, n);
        if (x) return { id: this.importId(x.id, x.key), name: x.name, type: x.type, key: x.key, import: n, external: true, resource: x.resource };
        return { id: snake(n), name: n, type: null, import: n, external: true };
      }
      if ('Fn::Sub' in v) {
        const arg = v['Fn::Sub'];
        const tpl = Array.isArray(arg) ? arg[0] : arg;
        const vars = Array.isArray(arg) && isObj(arg[1]) ? arg[1] : {};
        if (typeof tpl === 'string') {
          const m = /^\$\{([A-Za-z0-9]+)(?:\.[A-Za-z.]+)?\}/.exec(tpl);
          if (m && (this.resources[m[1]!] || this.implicit.has(m[1]!))) return this.endFor(m[1]!);
          if (m && m[1]! in vars) { const r = this.refOf(vars[m[1]!], depth + 1); if (r) return r; }
        }
      }
    }
    return this.refByText(this.str(v));
  }
  private refByText(s: string | undefined): End | null {
    if (!s) return null;
    const arn = endFromArn(s);
    if (arn) return this.localByKey(arn) ?? this.exportByKey(arn) ?? arn;
    const q = /^https:\/\/sqs\.[^/]+\.amazonaws\.com\/[^/]+\/([^/]+)$/.exec(s);
    if (q) { const e = { ...externalEnd('sqs_queue', q[1]!) }; return this.localByKey(e) ?? e; }
    for (const id of Object.keys(this.resources)) if (this.physicalName(id) === s && catalogue.resources[this.typeOf(id) ?? '']) return this.endFor(id);
    return null;
  }
  /** The node another repository exports under this key (with --exports), so one resource keeps one id. */
  exportByKey(e: End): End | null {
    if (!e.key) return null;
    const x = this.exportTable.find(x => !x.role && x.key === e.key);
    return x ? { id: this.importId(x.id, x.key), name: x.node_name, type: x.type, key: x.key, external: true, resource: x.resource } : null;
  }
  private localByKey(e: End): End | null {
    if (!e.key) return null;
    for (const id of Object.keys(this.resources)) if (this.key(id) === e.key) return this.endFor(id);
    return null;
  }
  /** Rule 5: snake_case of the logical id. CDK appends an 8-character hash to logical ids; it is dropped. */
  nodeId(id: string): string {
    return snake(this.path.split('/').includes('cdk.out') ? id.replace(/(?<=[a-z0-9])[0-9A-F]{8}$/, '') : id);
  }
  endFor(id: string): End {
    const name = this.physicalName(id);
    return { id: this.nodeId(id), name: name ?? id, type: this.nodeType(id), logical_id: id, key: this.key(id) ?? undefined };
  }
}

export const ENV_PARAM = new RegExp(catalogue.env_placeholders.parameters, 'i');
const ACCOUNT = /(?<![0-9])[0-9]{12}(?![0-9])/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Account ids and email addresses are never copied out of a target. */
export const scrubText = (s: string) => s.replace(ACCOUNT, '<acct>').replace(EMAIL, '<email>');
const safeJson = (s: string): Json => { try { return JSON.parse(s) as Json; } catch { return null; } };
export const getAtt = (a: Json | undefined): [string | undefined, string] => {
  if (Array.isArray(a)) return [typeof a[0] === 'string' ? a[0] : undefined, typeof a[1] === 'string' ? a[1] : ''];
  if (typeof a === 'string') { const i = a.indexOf('.'); return [a.slice(0, i), a.slice(i + 1)]; }
  return [undefined, ''];
};

const ARN_SERVICE: Record<string, (n: string) => string> = {
  'AWS::SQS::Queue': n => `arn:aws:sqs:<region>:<acct>:${n}`,
  'AWS::SNS::Topic': n => `arn:aws:sns:<region>:<acct>:${n}`,
  'AWS::Lambda::Function': n => `arn:aws:lambda:<region>:<acct>:function:${n}`,
  'AWS::Serverless::Function': n => `arn:aws:lambda:<region>:<acct>:function:${n}`,
  'AWS::DynamoDB::Table': n => `arn:aws:dynamodb:<region>:<acct>:table/${n}`,
  'AWS::Serverless::SimpleTable': n => `arn:aws:dynamodb:<region>:<acct>:table/${n}`,
  'AWS::S3::Bucket': n => `arn:aws:s3:::${n}`,
  'AWS::Events::EventBus': n => `arn:aws:events:<region>:<acct>:event-bus/${n}`,
  'AWS::StepFunctions::StateMachine': n => `arn:aws:states:<region>:<acct>:stateMachine:${n}`,
  'AWS::Serverless::StateMachine': n => `arn:aws:states:<region>:<acct>:stateMachine:${n}`,
};

export function externalEnd(type: string, name: string): End {
  const svc = Object.values(catalogue.arn_services).find(s => s.type === type);
  return { id: snake(name), name, type, key: svc ? svc.key.replace('{name}', name) : undefined, external: true, ...(name.includes('*') ? { pattern: true } : {}) };
}

/** An ARN as an endpoint, for the services the catalogue knows. */
export function endFromArn(s: string): End | null {
  const m = /^arn:[^:]*:([^:]+):[^:]*:[^:]*:(.+)$/.exec(s);
  if (!m) return null;
  const svc = m[1]!, rest = m[2]!;
  const spec = catalogue.arn_services[svc];
  let name: string | undefined;
  switch (svc) {
    case 'sqs': case 'sns': name = rest; break;
    case 'lambda': name = /^function:([^:]+)/.exec(rest)?.[1]; break;
    case 'dynamodb': name = /^table\/([^/]+)/.exec(rest)?.[1]; break;
    case 's3': name = rest.split('/')[0]; break;
    case 'events': name = /^event-bus\/(.+)$/.exec(rest)?.[1]; break;
    case 'states': name = /^stateMachine:([^:]+)/.exec(rest)?.[1]; break;
    case 'kinesis': name = /^stream\/(.+)$/.exec(rest)?.[1]; break;
  }
  if (!name) return null;
  if (!spec) return { id: snake(name), name, type: null, key: svc === 'kinesis' ? `aws:kinesis:stream:${name}` : `aws:${svc}:${name}`, external: true };
  return externalEnd(spec.type, name);
}

export const DEFAULT_BUS: End = { id: 'default_event_bus', name: 'default event bus', type: 'eventbridge_bus', key: 'aws:events:event-bus:default', external: true, resource: { provider: 'aws', type: 'AWS::Events::EventBus', physical_name: 'default' } };

const KEY_TYPES: [string, string][] = [
  ...Object.entries(catalogue.resources).map(([type, c]) => [c.key.replace('{name}', ''), type] as [string, string]),
  ['aws:kinesis:stream:', 'AWS::Kinesis::Stream'],
];
/** The AWS resource type a key belongs to (the first catalogue entry with that key pattern). */
export const awsTypeForKey = (key: string): string | undefined => KEY_TYPES.find(([p]) => key.startsWith(p))?.[1];

/**
 * The node to write for an endpoint the template refers to but does not define. A resource from another repository
 * keeps its key, so merge joins it to the defining repository's node; an outside system without a key (a schedule, a
 * subscriber, a SAM event source) gets `external:<what>:<stack>/<LogicalId>` from the construct that declares it.
 */
export function externalNode(e: End, evidence: Evidence, stack: string): ExternalNode {
  const key = e.key ?? (e.import ? `aws:cloudformation:export:${e.import}` : `external:${e.id}:${stack}`);
  const resource: NodeResource = e.resource
    ?? (e.import ? { provider: 'aws', type: 'Fn::ImportValue', physical_name: e.import }
      : { provider: 'aws', type: (e.key && awsTypeForKey(e.key)) ?? 'unknown', physical_name: e.name });
  return { id: e.id, type: e.type, name: e.name, key, resource, evidence: [evidence] };
}

export function evidenceAt(repo: Repo, path: string, text: string[], line: number, source: Evidence['source'], scrub: (s: string) => string = scrubText): Evidence {
  const quote = scrub((text[line - 1] ?? '').trim()).slice(0, 160);
  return { repo: repo.repo, ...(repo.commit ? { commit: repo.commit } : {}), path, line, source, quote };
}

function samStack(abs: string, repo: Repo): string | undefined {
  for (let d = dirname(abs); ; d = dirname(d)) {
    const f = join(d, 'samconfig.toml');
    if (existsSync(f)) { const m = /^\s*stack_name\s*=\s*["']([^"']+)["']/m.exec(readFileSync(f, 'utf8')); if (m) return m[1]; }
    if (d === repo.root || dirname(d) === d) return undefined;
  }
}
function defaultStack(t: Template): string {
  // a synthesized CDK template is named after its stack
  if (t.path.split('/').includes('cdk.out')) return basename(t.path).replace(/\.template\.json$/, '');
  const dir = dirname(t.path);
  const base = basename(t.path).replace(/\.(template\.)?(ya?ml|json|template)$/i, '');
  const parts = [t.repo.repo, ...(dir !== '.' ? [dir.replace(/\//g, '-')] : []), ...(base !== 'template' ? [base] : [])];
  return parts.join('-');
}
