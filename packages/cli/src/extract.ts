// Extractor commands. Each prints JSON to stdout, takes local paths only, and exits non-zero on error.
// `check` is registered in main.ts and shared with the renderer.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import type { SourceGraph } from '@flowgraph/core';
import { access, catalogue, codeRefs, coverage, diff, guide, links, merge, resources, scan, sfn, Template, repoFor, type AccessReport, type ScanReport } from '@flowgraph/extract';
import schema from '../../../schema/flowgraph.schema.json' with { type: 'json' };
import { register, UsageError, type Args } from './main.ts';

const out = (v: unknown) => process.stdout.write(JSON.stringify(v, null, 2) + '\n');
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? [v] : []);
const readData = <T>(file: string): T => parse(readFileSync(file, 'utf8')) as T;

function template(a: Args, name: string): Template {
  const file = a._[0];
  if (!file) throw new UsageError(`${name} needs a template file`);
  const t = new Template(file, repoFor(file, { root: str(a.flags.root), repo: str(a.flags.repo), commit: str(a.flags.commit) }), { stack: str(a.flags.stack), env: list(a.flags.env).flatMap(e => e.split(',')) });
  if (t.errors.length) throw new Error(`${t.path} could not be parsed: ${t.errors.join('; ')}`);
  if (!Object.keys(t.resources).length) throw new Error(`${t.path} is not a CloudFormation or SAM template (no Resources)`);
  return t;
}
const REPO_FLAGS = '[--root <repo>] [--repo <name>] [--commit <sha>] [--env <name,…>]';

register('schema', {
  usage: 'schema [--only schema|catalogue|guide]   JSON Schema, the AWS type catalogue and the authoring guide',
  run(a) {
    const all = { schema, catalogue, guide };
    const only = str(a.flags.only);
    if (only && !(only in all)) throw new UsageError('--only must be schema, catalogue or guide');
    out(only ? { [only]: all[only as keyof typeof all] } : all);
    return 0;
  },
});

register('scan', {
  usage: 'scan <repo> [--repo <name>] [--commit <sha>]   Infrastructure files by format; unsupported ones with a reason',
  run(a) {
    if (!a._[0]) throw new UsageError('scan needs a repository folder');
    out(scan(a._[0], { repo: str(a.flags.repo), commit: str(a.flags.commit) }));
    return 0;
  },
});

register('resources', {
  usage: `resources <template> ${REPO_FLAGS} [--stack <name>]   Resources with physical name, key and node type`,
  run(a) { out(resources(template(a, 'resources'))); return 0; },
});

register('links', {
  usage: `links <template> ${REPO_FLAGS}   Declared edges with evidence`,
  run(a) { out(links(template(a, 'links'))); return 0; },
});

register('access', {
  usage: `access <template> ${REPO_FLAGS}   Per function: IAM grants and environment variables that name resources`,
  run(a) { out(access(template(a, 'access'))); return 0; },
});

register('code-refs', {
  usage: 'code-refs <repo> [--access <access.json>]… [--handler <file|folder>]…   AWS SDK call sites per handler; inferred edges',
  run(a) {
    if (!a._[0]) throw new UsageError('code-refs needs a repository folder');
    const acc = list(a.flags.access).map(f => readData<AccessReport>(f));
    const handlers = [...list(a.flags.handler), ...a._.slice(1)];
    if (!acc.length && !handlers.length) throw new UsageError('code-refs needs --access <access.json> or --handler <path>');
    out(codeRefs(a._[0], { access: acc, handlers, repo: str(a.flags.repo), commit: str(a.flags.commit) }));
    return 0;
  },
});

register('sfn', {
  usage: `sfn <definition|template> [--id <LogicalId>] ${REPO_FLAGS}   States and the resource each task calls`,
  run(a) {
    if (!a._[0]) throw new UsageError('sfn needs a state machine definition or a template');
    out(sfn(a._[0], { id: str(a.flags.id), root: str(a.flags.root), repo: str(a.flags.repo), commit: str(a.flags.commit) }));
    return 0;
  },
});

register('merge', {
  usage: 'merge <part…> [-o <graph.yaml>]   One graph from partial files, nodes joined by key; conflicts listed',
  run(a) {
    if (!a._.length) throw new UsageError('merge needs partial graph files');
    const r = merge(a._.map(file => ({ file, graph: readData<SourceGraph>(file) })));
    const o = str(a.flags.o) ?? str(a.flags.out);
    if (o) {
      mkdirSync(dirname(resolve(o)), { recursive: true });
      writeFileSync(o, /\.json$/i.test(o) ? JSON.stringify(r.graph, null, 2) + '\n' : stringify(r.graph, { lineWidth: 0 }));
      out({ ok: true, out: o, nodes: r.graph.nodes.length, edges: r.graph.edges.length, joined: r.joined, conflicts: r.conflicts });
    } else out(r);
    return 0;
  },
});

register('coverage', {
  usage: 'coverage <graph> <scan.json…>   Template resources missing from the graph, with the reason; exit 1 if any is unexplained',
  run(a) {
    const [graph, ...scans] = a._;
    if (!graph || !scans.length) throw new UsageError('coverage needs a graph file and at least one scan output');
    const r = coverage(readData<SourceGraph>(graph), scans.map(f => readData<ScanReport>(f)));
    out(r);
    return r.ok ? 0 : 1;
  },
});

register('diff', {
  usage: 'diff <a> <b> [--by id|key]   Nodes and edges added, removed or changed',
  run(a) {
    const [x, y] = a._;
    if (!x || !y) throw new UsageError('diff needs two graph files');
    const by = str(a.flags.by) ?? 'id';
    if (by !== 'id' && by !== 'key') throw new UsageError('--by must be id or key');
    out(diff(readData<SourceGraph>(x), readData<SourceGraph>(y), { by }));
    return 0;
  },
});
