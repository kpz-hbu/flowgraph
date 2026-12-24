// Renderer commands: build, render, serve.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { checkText, draw, renderSvg, type CheckResult, type ElkLike, type IconPack, type SourceGraph } from '@flowgraph/core';
import { register, UsageError, type Args } from './main.ts';
import { awsIcons, diagramCss, fontCss, spriteIcons, themeCss } from './assets.ts';
import { buildPage } from './page.ts';

const require = createRequire(import.meta.url);
export const newElk = (): ElkLike => { const ELK = require('elkjs/lib/elk.bundled.js'); return new ELK(); };

export function iconsFor(g: SourceGraph, file: string): IconPack {
  const base = awsIcons();
  if (!g.icons || g.icons === 'aws') return base;
  return { ...base, ...spriteIcons(resolve(dirname(file), g.icons)) };
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
function printReport(r: CheckResult, stream: NodeJS.WriteStream) {
  for (const d of [...r.errors, ...r.warnings]) stream.write(`${d.file}:${d.line}:${d.column}: ${d.severity} ${d.code}: ${d.message}${d.path ? ` (${d.path})` : ''}\n`);
}
function load(file: string | undefined): { g: SourceGraph; file: string } {
  if (!file) throw new UsageError('a graph file is needed');
  const r = checkText(readFileSync(file, 'utf8'), file);
  printReport(r, process.stderr);
  if (!r.ok || !r.graph) { const e = new Error(`${file}: ${r.errors.length} errors`); (e as Error & { report?: unknown }).report = r; throw e; }
  return { g: r.graph, file };
}

register('build', {
  usage: 'build <graph> -o <page.html> [--elk inline|cdn] [--theme <css>]   Standalone page, layout computed at build time',
  async run(a: Args) {
    const out = str(a.flags.o) ?? str(a.flags.out);
    if (!out) throw new UsageError('build needs -o <page.html>');
    const elk = str(a.flags.elk) ?? 'inline';
    if (elk !== 'inline' && elk !== 'cdn') throw new UsageError('--elk must be inline or cdn');
    const { g, file } = load(a._[0]);
    const d = await draw(g, newElk());
    const html = await buildPage(g, d, { elk, theme: str(a.flags.theme), icons: iconsFor(g, file) });
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(out, html);
    process.stdout.write(JSON.stringify({ ok: true, out, bytes: Buffer.byteLength(html), nodes: g.nodes.length, edges: g.edges.length, drawn: { boxes: d.view.nodes.length, copies: d.view.nodes.filter(n => n.form !== 'node').length } }) + '\n');
    return 0;
  },
});

/** A standalone SVG; also the page the PNG is screenshotted from. */
export async function svgFor(g: SourceGraph, file: string, theme: 'light' | 'dark', themePath?: string) {
  const d = await draw(g, newElk());
  const css = fontCss() + themeCss(themePath) + diagramCss();
  return { svg: renderSvg(g, d.view, d.layout, d.routed, { icons: iconsFor(g, file), css, theme }), w: d.layout.width + 20, h: d.layout.height + 20 };
}

register('render', {
  usage: 'render <graph> --svg|--png <out> [--dark] [--scale 2] [--theme <css>]   Static image (PNG uses Playwright Chromium)',
  async run(a: Args) {
    const svgOut = str(a.flags.svg), pngOut = str(a.flags.png);
    if (!svgOut && !pngOut) throw new UsageError('render needs --svg <out> or --png <out>');
    const { g, file } = load(a._[0]);
    const theme = a.flags.dark ? 'dark' : 'light';
    const r = await svgFor(g, file, theme, str(a.flags.theme));
    const out = (svgOut ?? pngOut)!;
    mkdirSync(dirname(resolve(out)), { recursive: true });
    if (svgOut) writeFileSync(svgOut, r.svg);
    else {
      let pw: typeof import('playwright');
      try { pw = await import('playwright'); } catch { throw new Error('PNG output needs Playwright: npm install playwright && npx playwright install chromium'); }
      const browser = await pw.chromium.launch();
      try {
        const scale = Number(str(a.flags.scale) ?? 1) || 1;
        const page = await browser.newPage({ viewport: { width: Math.ceil(r.w), height: Math.ceil(r.h) }, deviceScaleFactor: scale, colorScheme: theme });
        await page.route('**/*', route => route.abort());
        await page.setContent(`<!DOCTYPE html><html><body style="margin:0">${r.svg}</body></html>`);
        await page.evaluate('document.fonts.ready');
        await page.locator('svg.fg').first().screenshot({ path: pngOut! });
      } finally { await browser.close(); }
    }
    process.stdout.write(JSON.stringify({ ok: true, out, width: Math.ceil(r.w), height: Math.ceil(r.h) }) + '\n');
    return 0;
  },
});

await import('./serve.ts');
await import('./extract.ts');
await import('./skill.ts');
