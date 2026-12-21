// code-refs <repo>: AWS SDK call sites per handler. With access reports as the handler list, each call is joined to the
// function's environment variables and IAM grants; when all three agree the result is an inferred edge (rule 3).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { catalogue } from './catalogue.ts';
import { pluginFor, type CodePlugin, type SdkCall } from './code/index.ts';
import type { AccessReport, EnvVar, FunctionAccess, Grant } from './access.ts';
import { endFromArn, evidenceAt, externalEnd, externalNode, relPath, repoFor, type End, type Evidence, type ExternalNode, type Repo } from './template.ts';

export interface CallRow extends SdkCall {
  file: string;
  evidence: Evidence;
  target?: End | null;
  signals?: { sdk: true; env: boolean; iam: boolean };
}
export interface HandlerRefs {
  function?: string; id?: string; template?: string;
  code: string; handler: string | null; runtime: string | null; plugin: string | null;
  /** The handler file and the local modules it imports; or every source file in the folder when the handler file was not found. */
  files: string[]; scanned: 'imports' | 'folder';
  calls: CallRow[];
}
/** Like a `links` link: `from` and `to` are the endpoints, `edge` is the edge to write. */
export interface InferredEdge {
  from: End; to: End; kind: string; label: string; confidence: 'inferred';
  evidence: Evidence[];
  edge: { from: string; to: string; kind: string; label: string; confidence: 'inferred'; evidence: Evidence[] };
}
export interface CodeRefsReport {
  repo: string; commit?: string; plugins: string[];
  handlers: HandlerRefs[];
  inferred: InferredEdge[];
  /** Targets of inferred edges that the function's template does not define, with the node to write (as in `links`). */
  external: (End & { node: ExternalNode })[];
  /** Calls where IAM, environment variable and SDK call do not all agree; never drawn as inferred. */
  unmatched: { function?: string; file: string; line: number; service: string; operation: string; missing: string[] }[];
}

const SKIP_DIR = new Set(['node_modules', '.aws-sam', '.git', '__pycache__', 'test', 'tests', '__tests__', 'dist', 'build', '.venv', 'venv']);
const isTest = (f: string) => /(\.test\.|\.spec\.|^test_.*\.py$|_test\.py$|\.d\.ts$)/.test(f.split('/').pop()!);

function sourceFiles(dir: string, p: CodePlugin): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) { if (!SKIP_DIR.has(e.name) && !e.name.startsWith('.')) walk(join(d, e.name)); }
      else if (p.extensions.includes(extname(e.name)) && !isTest(e.name)) out.push(join(d, e.name));
    }
  };
  walk(dir);
  return out.sort();
}

function handlerFile(dir: string, handler: string | null, p: CodePlugin): string | null {
  if (!handler) return null;
  const mod = handler.slice(0, handler.lastIndexOf('.'));
  const base = p.id.startsWith('python') ? join(dir, mod.replace(/\./g, '/')) : join(dir, mod);
  for (const ext of p.extensions) if (existsSync(base + ext)) return base + ext;
  return null;
}

/** The handler file and the local modules it imports, transitively. */
function withImports(first: string, root: string, p: CodePlugin): string[] {
  const seen = new Set<string>(), queue = [first];
  while (queue.length) {
    const f = queue.shift()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const text = readFileSync(f, 'utf8');
    const cands: string[] = [];
    if (p.id.startsWith('python')) {
      for (const m of text.matchAll(/^\s*(?:from\s+(\.*)([\w.]*)\s+import|import\s+([\w.]+))/gm)) {
        const rel = m[1] ?? '', mod = (m[2] ?? m[3] ?? '').replace(/\./g, '/');
        const bases = rel ? [resolve(dirname(f), '../'.repeat(Math.max(0, rel.length - 1)), mod)] : [join(root, mod), join(dirname(f), mod)];
        for (const b of bases) cands.push(b + '.py', join(b, '__init__.py'));
      }
    } else {
      for (const m of text.matchAll(/(?:from\s*|require\(\s*|import\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
        const b = resolve(dirname(f), m[1]!.replace(/\.(m?js|cjs)$/, ''));
        for (const ext of ['', ...p.extensions]) cands.push(b + ext);
        for (const ext of p.extensions) cands.push(join(b, 'index' + ext));
      }
    }
    for (const c of cands) if (existsSync(c) && statSync(c).isFile() && c.startsWith(root + sep)) { queue.push(c); break; }
  }
  return [...seen];
}

const IAM_OP: Record<string, string> = { 'lambda:Invoke': 'lambda:InvokeFunction', 'lambda:InvokeAsync': 'lambda:InvokeFunction' };
function actionMatches(actions: string[], iam: string, operation: string): boolean {
  const wanted = IAM_OP[`${iam}:${operation}`] ?? `${iam}:${operation}`;
  return actions.some(a => a === '*' || new RegExp('^' + a.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i').test(wanted));
}
const globMatch = (pattern: string, s: string) => new RegExp('^' + pattern.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(s);
function sameEnd(a: End | null, b: End | null): boolean {
  if (!a || !b) return false;
  if (a.logical_id && b.logical_id) return a.logical_id === b.logical_id;
  if (a.key && b.key) return a.key === b.key || globMatch(a.key, b.key);
  return false;
}

/** The resource an environment variable or literal names, typed by the SDK service that uses it. */
function endFor(service: string, env: EnvVar | undefined, literal: string | undefined): End | null {
  if (env?.ref) return env.ref;
  const text = env?.value ?? literal;
  if (!text || text.includes('<import:')) return null;
  if (text.startsWith('arn:')) return endFromArn(text);
  const q = /^https:\/\/sqs\.[^/]+\.amazonaws\.com\/[^/]+\/([^/]+)$/.exec(text);
  if (q) return externalEnd('sqs_queue', q[1]!);
  const type = catalogue.sdk[service]?.type;
  return type ? externalEnd(type, text) : null;
}

export function codeRefs(repoPath: string, opts: { handlers?: string[]; access?: AccessReport[]; repo?: string; commit?: string } = {}): CodeRefsReport {
  const repo: Repo = repoFor(repoPath, { root: repoPath, repo: opts.repo, commit: opts.commit });
  const handlers: HandlerRefs[] = [];
  const inferred = new Map<string, InferredEdge>();
  const external = new Map<string, End & { node: ExternalNode }>();
  const unmatched: CodeRefsReport['unmatched'] = [];
  const texts = new Map<string, string[]>();
  const ev = (abs: string, line: number): Evidence => {
    if (!texts.has(abs)) texts.set(abs, readFileSync(abs, 'utf8').split(/\r?\n/));
    return evidenceAt(repo, relPath(repo, abs), texts.get(abs)!, line, 'code');
  };

  const scan = (abs: string, handler: string | null, runtime: string | null, fn?: FunctionAccess, template?: string, stack?: string) => {
    const isDir = statSync(abs).isDirectory();
    const p = pluginFor(runtime, isDir ? undefined : abs);
    const row: HandlerRefs = { ...(fn ? { function: fn.logical_id, id: fn.id } : {}), ...(template ? { template } : {}), code: relPath(repo, abs), handler, runtime, plugin: p?.id ?? null, files: [], scanned: 'imports', calls: [] };
    handlers.push(row);
    if (!p) return;
    const first = isDir ? handlerFile(abs, handler, p) : abs;
    const files = first ? withImports(first, isDir ? abs : dirname(abs), p) : sourceFiles(abs, p);
    row.scanned = first ? 'imports' : 'folder';
    row.files = files.map(f => relPath(repo, f));
    for (const f of files) {
      for (const c of p.scan(readFileSync(f, 'utf8'))) {
        const call: CallRow = { ...c, file: relPath(repo, f), evidence: ev(f, c.line) };
        row.calls.push(call);
        if (!fn) continue;
        const env = c.resource?.env ? fn.env.find(e => e.name === c.resource!.env) : undefined;
        const target = endFor(c.service, env, c.resource?.literal);
        const spec = catalogue.sdk[c.service];
        const grant: Grant | undefined = target && spec ? fn.grants.find(g => actionMatches(g.actions, spec.iam, c.operation) && g.resources.some(r => sameEnd(r.end, target))) : undefined;
        call.target = target;
        call.signals = { sdk: true, env: !!env, iam: !!grant };
        if (env && grant && target && spec) {
          const k = `${fn.id}>${target.id}>${spec.kind}`;
          const prev = inferred.get(k);
          const evs = [grant.evidence, env.evidence, call.evidence];
          if (prev) {
            if (!prev.label.split(', ').includes(c.operation)) prev.label += ', ' + c.operation;
            for (const e of evs) if (!prev.evidence.some(x => x.path === e.path && x.line === e.line)) prev.evidence.push(e);
          } else inferred.set(k, { from: { id: fn.id, name: fn.name, type: 'lambda', logical_id: fn.logical_id, key: fn.key ?? undefined }, to: target, kind: spec.kind, label: c.operation, confidence: 'inferred', evidence: evs, edge: null as never });
          // the variable that names it is the evidence for a resource another repository defines
          if (target.external && !external.has(target.id)) external.set(target.id, { ...target, node: externalNode(target, env.evidence, stack ?? repo.repo) });
        } else {
          unmatched.push({ function: fn.logical_id, file: call.file, line: c.line, service: c.service, operation: c.operation,
            missing: [...(!c.resource ? ['resource argument'] : []), ...(c.resource && !env ? ['environment variable'] : []), ...(!grant ? ['IAM grant'] : [])] });
        }
      }
    }
  };

  for (const a of opts.access ?? []) for (const fn of a.functions) {
    if (!fn.code || fn.code === 'inline') continue;
    const abs = resolve(repo.root, fn.code);
    if (existsSync(abs)) scan(abs, fn.handler, fn.runtime, fn, a.template, a.stack);
  }
  for (const h of opts.handlers ?? []) {
    const abs = resolve(h);
    if (!existsSync(abs)) throw new Error(`handler path ${h} does not exist`);
    scan(abs, null, null);
  }
  const edges = [...inferred.values()];
  // evidence is shared with the item, so the edge stays complete when a later call adds to it
  for (const e of edges) e.edge = { from: e.from.id, to: e.to.id, kind: e.kind, label: e.label, confidence: 'inferred', evidence: e.evidence };
  return { repo: repo.repo, ...(repo.commit ? { commit: repo.commit } : {}), plugins: ['python-boto3', 'js-aws-sdk-v3'], handlers, inferred: edges, external: [...external.values()], unmatched };
}
