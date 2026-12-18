// Python handlers using boto3: clients, resources (Table, Bucket), and the calls made on them.
import { catalogue } from '../catalogue.ts';
import { balanced, lineAt, pascal, serviceOf, stripComments, type CodePlugin, type SdkCall } from './index.ts';

const ENV = String.raw`os\.(?:environ\[\s*['"](\w+)['"]\s*\]|environ\.get\(\s*['"](\w+)['"][^)]*\)|getenv\(\s*['"](\w+)['"][^)]*\))`;
const envIn = (expr: string) => { const m = new RegExp(ENV).exec(expr); return m ? m[1] ?? m[2] ?? m[3] : undefined; };
/** Methods that are not API operations. */
const NOT_OPS = new Set(['get_paginator', 'get_waiter', 'can_paginate', 'close', 'meta', 'exceptions', 'load', 'reload', 'wait_until_exists', 'objects', 'batch_writer']);

export const python: CodePlugin = {
  id: 'python-boto3',
  runtimes: /^python/,
  extensions: ['.py'],
  scan(source: string): SdkCall[] {
    const text = stripComments(source, 'hash');
    const env = new Map<string, string>();       // variable -> environment variable
    const literal = new Map<string, string>();   // variable -> string literal
    const clients = new Map<string, string>();   // variable -> service
    const bound = new Map<string, { service: string; param: string; expr: string }>(); // Table / Bucket variable -> resource
    for (const m of text.matchAll(new RegExp(String.raw`^\s*([A-Za-z_][\w.]*)\s*=\s*${ENV}`, 'gm'))) env.set(m[1]!, m[2] ?? m[3] ?? m[4]!);
    for (const m of text.matchAll(/^\s*([A-Za-z_][\w.]*)\s*=\s*(?:[rbuf]?)(['"])([^'"\n]+)\2\s*$/gm)) literal.set(m[1]!, m[3]!);
    const resolveExpr = (expr: string) => {
      const e = expr.trim();
      const fromEnv = envIn(e) ?? env.get(e);
      const lit = /^['"]([^'"]+)['"]$/.exec(e)?.[1] ?? literal.get(e);
      return { expr: e, ...(fromEnv ? { env: fromEnv } : {}), ...(lit ? { literal: lit } : {}) };
    };
    // x = boto3.client('sqs') / boto3.resource('dynamodb') / session.client("s3", ...)
    for (const m of text.matchAll(/^\s*([A-Za-z_][\w.]*)\s*=\s*[\w.()]*?\.(?:client|resource)\(\s*['"]([\w-]+)['"]/gm)) {
      const svc = serviceOf(m[2]!);
      if (svc) clients.set(m[1]!, svc);
    }
    // t = dynamodb.Table(os.environ["T"]) / boto3.resource("dynamodb").Table(...) ; b = s3.Bucket(...)
    for (const m of text.matchAll(/^\s*([A-Za-z_][\w.]*)\s*=\s*([\w.]+(?:\([^)]*\))?)\.(Table|Bucket)\(/gm)) {
      const base = m[2]!;
      const svc = clients.get(base) ?? (/resource\(\s*['"]([\w-]+)['"]/.exec(base) ? serviceOf(/resource\(\s*['"]([\w-]+)['"]/.exec(base)![1]!) : undefined);
      if (!svc) continue;
      const open = m.index! + m[0].length - 1;
      bound.set(m[1]!, { service: svc, param: m[3] === 'Table' ? 'TableName' : 'Bucket', expr: balanced(text, open) });
    }
    const calls: SdkCall[] = [];
    for (const m of text.matchAll(/\b([A-Za-z_][\w.]*?)\.([a-z_][a-z0-9_]*)\s*\(/g)) {
      const client = m[1]!, method = m[2]!;
      const b = bound.get(client);
      const svc = b?.service ?? clients.get(client);
      if (!svc || NOT_OPS.has(method)) continue;
      const args = balanced(text, m.index! + m[0].length - 1);
      const line = lineAt(text, m.index!);
      if (b) { calls.push({ line, service: svc, operation: pascal(method), client, resource: { param: b.param, ...resolveExpr(b.expr) } }); continue; }
      let resource: SdkCall['resource'] = null;
      for (const param of catalogue.sdk[svc]?.params ?? []) {
        const pm = new RegExp(String.raw`(?:\b${param}\s*=|['"]${param}['"]\s*:)\s*`).exec(args);
        if (!pm) continue;
        const rest = args.slice(pm.index + pm[0].length);
        const expr = /^(os\.\w+(?:\[[^\]]*\]|\([^)]*\))|[rbuf]?['"][^'"]*['"]|[\w.]+(?:\[[^\]]*\])?)/.exec(rest)?.[0] ?? rest.split(/[,)\n]/)[0]!;
        resource = { param, ...resolveExpr(expr) };
        break;
      }
      calls.push({ line, service: svc, operation: pascal(method), client, resource });
    }
    return calls;
  },
};
