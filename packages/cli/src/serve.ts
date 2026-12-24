// flowgraph serve: a local app that renders every graph it is given, and reloads watched files on save.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { checkText, type Diagnostic, type SourceGraph } from '@flowgraph/core';
import { register, UsageError, type Args } from './main.ts';
import { awsIcons, elkSource } from './assets.ts';
import { appPage } from './page.ts';

export interface Entry {
  id: string;
  title: string;
  /** File path relative to the working directory, or 'posted'. */
  source: string;
  file?: string;
  ok: boolean;
  errors: number;
  warnings: number;
  updated: number;
  graph: SourceGraph | null;
  report: { errors: Diagnostic[]; warnings: Diagnostic[] };
}

const GRAPH_EXT = new Set(['.yaml', '.yml', '.json']);
const MAX_BODY = 8 * 1024 * 1024;
const slug = (p: string) => p.replace(/\.(ya?ml|json)$/i, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'graph';

export class Store {
  entries = new Map<string, Entry>();
  private listeners = new Set<(id: string) => void>();
  private seq = 0;
  private cwd: string;
  constructor(cwd: string) { this.cwd = cwd; }
  on(f: (id: string) => void) { this.listeners.add(f); return () => this.listeners.delete(f); }
  private emit(id: string) { for (const f of this.listeners) f(id); }

  /** Checks text and stores it; an invalid version keeps the last valid graph. */
  put(id: string, text: string, source: string, file?: string): Entry {
    const r = checkText(text, source);
    const prev = this.entries.get(id);
    const e: Entry = {
      id, source, file, ok: r.ok, errors: r.errors.length, warnings: r.warnings.length, updated: ++this.seq,
      title: r.graph?.meta?.title ?? prev?.title ?? source,
      graph: r.graph ?? prev?.graph ?? null,
      report: { errors: r.errors, warnings: r.warnings },
    };
    this.entries.set(id, e);
    this.emit(id);
    return e;
  }
  loadFile(file: string): Entry | null {
    let text: string;
    try { text = readFileSync(file, 'utf8'); } catch { return null; }
    if (!/schema["']?\s*:\s*["']?flowgraph\/v1/.test(text)) return null; // not a graph file
    const rel = relative(this.cwd, file) || file;
    return this.put(slug(rel.split(sep).join('/')), text, rel.split(sep).join('/'), file);
  }
  post(text: string, id?: string): Entry {
    const key = id && this.entries.get(id)?.source === 'posted' ? id : createHash('sha256').update(text).digest('hex').slice(0, 8);
    return this.put(key, text, 'posted');
  }
}

function graphFiles(dir: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(dir, { recursive: true }) as string[]) {
    if (f.split(sep).some(p => p === 'node_modules' || p.startsWith('.'))) continue;
    const full = join(dir, f);
    if (GRAPH_EXT.has(extname(f).toLowerCase()) && statSync(full).isFile()) out.push(full);
  }
  return out.sort();
}

/** Watches files and folders; each change is reloaded after a short debounce. */
export function watchPaths(store: Store, paths: string[]): FSWatcher[] {
  const timers = new Map<string, NodeJS.Timeout>();
  const later = (file: string) => {
    clearTimeout(timers.get(file));
    timers.set(file, setTimeout(() => { timers.delete(file); if (existsSync(file)) store.loadFile(file); }, 40));
  };
  const ws: FSWatcher[] = [];
  for (const p of paths) {
    const abs = resolve(p);
    if (!existsSync(abs)) {
      // not written yet: an agent starts serve before it writes parts/ and graph.yaml, so watch the nearest folder that exists
      let base = dirname(abs);
      while (!existsSync(base)) base = dirname(base);
      ws.push(watch(base, { recursive: true }, (_ev, name) => {
        if (!name) return;
        const full = join(base, name.toString());
        if ((full === abs || full.startsWith(abs + sep)) && GRAPH_EXT.has(extname(full).toLowerCase())) later(full);
      }));
      continue;
    }
    if (statSync(abs).isDirectory()) {
      for (const f of graphFiles(abs)) store.loadFile(f);
      ws.push(watch(abs, { recursive: true }, (_ev, name) => {
        if (name && GRAPH_EXT.has(extname(name).toLowerCase())) later(join(abs, name.toString()));
      }));
    } else {
      store.loadFile(abs);
      // watch the folder, so editors that replace the file on save are still seen
      const dir = resolve(abs, '..');
      ws.push(watch(dir, (_ev, name) => { if (name && join(dir, name.toString()) === abs) later(abs); }));
    }
  }
  return ws;
}

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src data:; img-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export interface ServeOptions { host: string; port: number }

export async function startServer(store: Store, o: ServeOptions) {
  const page = await appPage(awsIcons(), [...store.entries.values()].flatMap(e => (e.graph ? [e.graph] : [])));
  const elk = elkSource();
  const clients = new Set<ServerResponse>();
  store.on(id => { for (const c of clients) c.write(`event: changed\ndata: ${id}\n\n`); });

  const server = createServer((req, res) => {
    try { handle(req, res); } catch (e) { send(res, 500, { error: e instanceof Error ? e.message : String(e) }); }
  });
  const port = () => (server.address() as { port: number }).port;
  /** Host and Origin checks against DNS rebinding and cross-site requests (mockup Q12). */
  const allowedHosts = () => {
    const p = port();
    const names = o.host === '127.0.0.1' || o.host === 'localhost' || o.host === '::1' ? ['127.0.0.1', 'localhost', '[::1]'] : [o.host.includes(':') ? `[${o.host}]` : o.host];
    return new Set(names.map(n => `${n}:${p}`));
  };
  const send = (res: ServerResponse, code: number, body: unknown, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', ...SECURITY_HEADERS });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const summary = (e: Entry) => ({ id: e.id, title: e.title, source: e.source, ok: e.ok, errors: e.errors, warnings: e.warnings, updated: e.updated, link: `/g/${e.id}` });

  function handle(req: IncomingMessage, res: ServerResponse) {
    const hosts = allowedHosts();
    if (!req.headers.host || !hosts.has(req.headers.host)) return send(res, 421, { error: 'unexpected Host header' });
    const origin = req.headers.origin;
    if (origin !== undefined && !hosts.has(origin.replace(/^http:\/\//, ''))) return send(res, 403, { error: 'cross-origin requests are not allowed' });
    if (req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'cross-site requests are not allowed' });
    const url = new URL(req.url ?? '/', 'http://local');
    const path = url.pathname;
    if (req.method === 'GET') {
      if (path === '/') { res.writeHead(302, { location: store.entries.size ? `/g/${[...store.entries.keys()][0]}` : '/g/' }); return res.end(); }
      if (path === '/g/' || /^\/g\/[^/]+$/.test(path)) return send(res, 200, page.html, 'text/html; charset=utf-8');
      if (path === '/app.js') return send(res, 200, page.js, 'text/javascript; charset=utf-8');
      if (path === '/app.css') return send(res, 200, page.css, 'text/css; charset=utf-8');
      if (path === '/elk.js') return send(res, 200, elk, 'text/javascript; charset=utf-8');
      if (path === '/api/graphs') return send(res, 200, [...store.entries.values()].map(summary));
      const m = /^\/api\/graphs\/([^/]+)$/.exec(path);
      if (m) {
        const e = store.entries.get(decodeURIComponent(m[1]!));
        return e ? send(res, 200, { ...summary(e), graph: e.graph, report: e.report }) : send(res, 404, { error: 'no such graph' });
      }
      if (path === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', ...SECURITY_HEADERS });
        res.write(': flowgraph\n\n');
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
        req.on('close', () => { clearInterval(ping); clients.delete(res); });
        return;
      }
      return send(res, 404, { error: 'not found' });
    }
    if (req.method === 'POST' && path === '/api/graphs') {
      const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (!['application/json', 'application/yaml', 'application/x-yaml', 'text/yaml'].includes(ct)) return send(res, 415, { error: 'send YAML or JSON with a content type of application/yaml or application/json' });
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BODY) { send(res, 413, { error: 'graph too large' }); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        if (res.writableEnded) return;
        const e = store.post(Buffer.concat(chunks).toString('utf8'), url.searchParams.get('id') ?? undefined);
        send(res, e.ok ? 201 : 422, { ...summary(e), report: e.report });
      });
      return;
    }
    send(res, 405, { error: 'method not allowed' });
  }

  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(o.port, o.host, () => ok()); });
  const close = () => new Promise<void>(ok => { for (const c of clients) c.end(); server.close(() => ok()); server.closeAllConnections(); });
  return { server, port: port(), close };
}

register('serve', {
  usage: 'serve [paths…] [--port 4173] [--host 127.0.0.1] [--open] [--allow-remote]   Local app; reloads watched files on save',
  async run(a: Args) {
    const host = typeof a.flags.host === 'string' ? a.flags.host : '127.0.0.1';
    const port = Number(a.flags.port ?? 4173);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError('--port must be a port number');
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) process.stderr.write(`warning: serving on ${host}, which other machines may reach. Graphs can describe internal infrastructure.\n`);
    // serve has no feature that fetches a remote URL, so --allow-remote has nothing to allow.
    if (a.flags['allow-remote']) process.stderr.write('warning: --allow-remote has no effect; serve never fetches remote URLs\n');
    const store = new Store(process.cwd());
    const watchers = watchPaths(store, a._);
    for (const p of a._) if (!existsSync(p)) process.stderr.write(`${p} does not exist yet; it is shown as soon as it is written\n`);
    const s = await startServer(store, { host, port });
    const shown = host.includes(':') ? `[${host}]` : host;
    const url = `http://${shown}:${s.port}/`;
    process.stdout.write(JSON.stringify({ ok: true, url, graphs: [...store.entries.values()].map(e => ({ id: e.id, source: e.source, ok: e.ok, link: `${url}g/${e.id}` })) }) + '\n');
    for (const e of store.entries.values()) if (!e.ok) for (const d of e.report.errors) process.stderr.write(`${d.file}:${d.line}:${d.column}: error ${d.code}: ${d.message}\n`);
    if (a.flags.open) spawn(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [url], { stdio: 'ignore', detached: true }).unref();
    await new Promise<void>(done => {
      const stop = () => { for (const w of watchers) w.close(); void s.close().then(done); };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return 0;
  },
});
