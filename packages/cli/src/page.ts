// Step 7 · Package: one HTML file with the graph, its layout, the runtime, the theme, the fonts and the icons in use.
import { iconDefs, iconOf, type Drawing, type IconPack, type SourceGraph } from '@flowgraph/core';
import { ELK_CDN_URL, buildRuntime, cspHash, diagramCss, elkSource, fontCss, pageCss, sri, themeCss } from './assets.ts';

const jsonScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const escAttr = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

export interface PageOptions { elk: 'inline' | 'cdn'; theme?: string; icons: IconPack }

function iconSprite(g: SourceGraph, icons: IconPack, d?: Drawing): string {
  const used = new Set<string>([...Object.values(g.types).map(t => t.icon ?? ''), ...g.nodes.map(n => n.icon ?? ''), ...(d ? d.view.nodes.map(n => iconOf(g, n)) : [])].filter(Boolean));
  return `<svg width="0" height="0" class="sprite" aria-hidden="true"><defs>${iconDefs(g, icons, used)}</defs></svg>`;
}

/** A standalone page for one graph, with the layout computed at build time. */
export async function buildPage(g: SourceGraph, d: Drawing, o: PageOptions): Promise<string> {
  const rt = await buildRuntime();
  const css = fontCss() + themeCss(o.theme) + diagramCss() + pageCss();
  const elk = o.elk === 'inline' ? elkSource() : null;
  const data = jsonScript({ graph: g, drawing: d, ...(o.elk === 'cdn' ? { cdn: { url: ELK_CDN_URL, integrity: sri(elkSource()) } } : {}) });
  const scripts = [rt.static, ...(elk ? [elk] : [])];
  const csp = [
    "default-src 'none'",
    `script-src ${scripts.map(cspHash).join(' ')}${o.elk === 'cdn' ? ' https://cdn.jsdelivr.net' : ''}`,
    `style-src ${cspHash(css)}`,
    'font-src data:', 'img-src data:', "base-uri 'none'", "form-action 'none'",
  ].join('; ');
  const sprite = iconSprite(g, o.icons, d);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escAttr(csp)}">
<meta name="generator" content="flowgraph">
<title>${escAttr(g.meta?.title ?? 'flowgraph')}</title>
<style>${css}</style>
</head>
<body>
${sprite}
<div id="app"></div>
<script id="fg-data" type="application/json">${data}</script>
${elk ? `<script>${elk}</script>\n` : ''}<script>${rt.static}</script>
</body>
</html>
`;
}

/** The serve app shell: graphs arrive over the API, elkjs is served by the local server. */
export async function appPage(icons: IconPack, iconsUsed: SourceGraph[]): Promise<{ html: string; js: string; css: string }> {
  const rt = await buildRuntime();
  const css = fontCss() + themeCss() + diagramCss() + pageCss();
  const merged: SourceGraph = { schema: 'flowgraph/v1', types: {}, kinds: {}, groups: [{ id: 'x', title: 'x' }], nodes: [], edges: [] };
  for (const g of iconsUsed) { Object.assign(merged.types, g.types); merged.nodes.push(...g.nodes); }
  // every icon of the pack is available, so posted and dropped graphs find theirs
  const sprite = `<svg width="0" height="0" class="sprite" aria-hidden="true"><defs>${iconDefs(merged, icons, new Set(Object.keys(icons)))}</defs></svg>`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>flowgraph</title>
<link rel="stylesheet" href="/app.css">
</head>
<body>
${sprite}
<div id="app"></div>
<script src="/elk.js"></script>
<script src="/app.js"></script>
</body>
</html>
`;
  return { html, js: rt.app, css };
}
