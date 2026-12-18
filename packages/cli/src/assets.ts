// Files the renderer ships with: fonts, theme, icons, the bundled runtime and elkjs. Paths are resolved from this package.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IconPack } from '@flowgraph/core';

const require = createRequire(import.meta.url);
/** Repository (or installed package) root: the folder that holds schema/, themes/, icons/ and assets/. */
export const ROOT = (() => {
  let d = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) { if (existsSync(join(d, 'schema', 'flowgraph.schema.json'))) return d; d = dirname(d); }
  throw new Error('flowgraph: cannot find the package root');
})();
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

export const ELK_VERSION = '0.9.3';
export const ELK_CDN_URL = `https://cdn.jsdelivr.net/npm/elkjs@${ELK_VERSION}/lib/elk.bundled.js`;
export const elkPath = () => require.resolve('elkjs/lib/elk.bundled.js');
let elkSrc: string | null = null;
export const elkSource = () => (elkSrc ??= readFileSync(elkPath(), 'utf8'));
export const sri = (s: string) => 'sha384-' + createHash('sha384').update(s).digest('base64');
export const cspHash = (s: string) => `'sha256-${createHash('sha256').update(s).digest('base64')}'`;

export function fontCss(): string {
  return ['400', '500', '600', '700'].map(w =>
    `@font-face{font-family:Inter;font-style:normal;font-weight:${w};font-display:block;src:url(data:font/woff2;base64,${readFileSync(join(ROOT, `assets/fonts/inter-${w}.woff2`)).toString('base64')}) format("woff2")}`).join('');
}
export const themeCss = (path?: string) => path ? readFileSync(path, 'utf8') : read('themes/default.css');
/** From a clone the runtime is read from its sources; the installed package ships it built in dist/runtime/. */
const SOURCES = existsSync(join(ROOT, 'packages/runtime/src/static.ts'));
const runtimeFile = (name: string) => (SOURCES ? `packages/runtime/src/${name}` : `dist/runtime/${name}`);
export const diagramCss = () => read(runtimeFile('diagram.css'));
export const pageCss = () => read(runtimeFile('page.css'));

export function awsIcons(): IconPack { return JSON.parse(read('icons/aws/icons.json')) as IconPack; }

/** Reads a custom SVG sprite of <symbol id=...> elements, stripping scripts, styles, event handlers, external links and foreignObject. */
export function spriteIcons(path: string): IconPack {
  const text = readFileSync(path, 'utf8');
  const out: IconPack = {};
  for (const m of text.matchAll(/<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/gi)) {
    const attrs = m[1]!, id = /\bid\s*=\s*["']([a-z0-9_-]+)["']/i.exec(attrs)?.[1];
    if (!id) continue;
    const viewBox = /\bviewBox\s*=\s*["']([-\d.\s,]+)["']/i.exec(attrs)?.[1] ?? '0 0 64 64';
    out[id.replace(/^ic-/, '')] = { viewBox, body: sanitizeSvg(m[2]!), title: /<title>([^<]*)<\/title>/i.exec(m[2]!)?.[1] ?? id };
  }
  return out;
}
export function sanitizeSvg(body: string): string {
  let s = body;
  let prev;
  do {
    prev = s;
    s = s.replace(/<(script|style|foreignObject|iframe|object|embed|title)\b[\s\S]*?<\/\1\s*>/gi, '')
      .replace(/<(script|style|foreignObject|iframe|object|embed|image|a)\b[^>]*\/?>/gi, '')
      .replace(/<\/(a)\s*>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s+(xlink:)?href\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, '')
      .replace(/\s+style\s*=\s*("[^"]*"|'[^']*')/gi, '')
      .replace(/url\(\s*['"]?(?!#)[^)]*\)/gi, 'none');
  } while (s !== prev);
  return s;
}

/** Bundles the runtime with esbuild when dist/ is missing or older than the sources. */
export async function buildRuntime(opts: { force?: boolean; dist?: string } = {}): Promise<{ static: string; app: string }> {
  if (!SOURCES) return { static: read('dist/runtime/static.js'), app: read('dist/runtime/app.js') };
  const dist = opts.dist ?? join(ROOT, 'packages/runtime/dist');
  const files = { static: join(dist, 'static.js'), app: join(dist, 'app.js') };
  const srcDir = join(ROOT, 'packages/runtime/src');
  const fresh = !opts.force && existsSync(files.static) && existsSync(files.app) && (!existsSync(srcDir) || newest([srcDir, join(ROOT, 'packages/core/src')]) <= Math.min(statSync(files.static).mtimeMs, statSync(files.app).mtimeMs));
  if (!fresh) {
    let esbuild: typeof import('esbuild');
    try { esbuild = await import('esbuild'); } catch { throw new Error('the viewer runtime is not built and esbuild is not installed; run npm install in the flowgraph folder'); }
    for (const [name, out] of Object.entries(files)) {
      await esbuild.build({
        entryPoints: [join(srcDir, name + '.ts')], outfile: out, bundle: true, format: 'iife', target: 'es2022', minify: true,
        legalComments: 'none', logLevel: 'silent', charset: 'utf8',
        alias: { '@flowgraph/core/browser': join(ROOT, 'packages/core/src/browser.ts') },
      });
    }
  }
  return { static: readFileSync(files.static, 'utf8'), app: readFileSync(files.app, 'utf8') };
}
function newest(dirs: string[]): number {
  let t = 0;
  for (const d of dirs) for (const f of require('node:fs').readdirSync(d, { recursive: true }) as string[]) t = Math.max(t, statSync(join(d, f)).mtimeMs);
  return t;
}
