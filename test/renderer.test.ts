// Renderer acceptance criteria 6 to 10, on the public example and fixtures.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Browser } from 'playwright';
import { stringify, parse } from 'yaml';
import { cli, root } from './helpers.ts';
import { compareGolden, diagramShot, launch, offlinePage, pixelRatio, ready, serve } from './browser.ts';

const tmp = root + 'test/.tmp/renderer/';
let b: Browser;
beforeAll(async () => {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  b = await launch();
});
afterAll(async () => { await b?.close(); });

const build = (graph: string, out: string, extra: string[] = []) => cli(['build', graph, '-o', out, ...extra]);

/** An example-sized graph scaled up past the reference size (106 nodes, 168 edges) by repeating the shop example. */
function bigGraph(copies: number): string {
  const g = parse(readFileSync(root + 'examples/shop-orders.yaml', 'utf8'));
  const nodes = [], edges = [];
  for (let c = 0; c < copies; c++) {
    const sfx = c ? `_${c}` : '';
    for (const n of g.nodes) nodes.push({ ...n, id: n.id + sfx, name: n.name + (c ? ` ${c}` : '') });
    for (const e of g.edges) edges.push({ ...e, from: e.from + sfx, to: e.to + sfx });
  }
  return stringify({ ...g, nodes, edges });
}

describe('6 · a built page opens with the network off and matches serve', () => {
  it('loads no remote resource and draws the same diagram as serve', async () => {
    expect(build('examples/shop-orders.yaml', tmp + 'shop.html').code).toBe(0);
    const html = readFileSync(tmp + 'shop.html', 'utf8');
    expect(html).toContain('Content-Security-Policy');
    expect(html).not.toMatch(/<(script|link)[^>]+(src|href)="https?:/);

    const a = await offlinePage(b);
    await a.page.goto('file://' + tmp + 'shop.html');
    await ready(a.page);
    expect(a.blocked).toEqual([]);
    expect(a.errors).toEqual([]);
    const built = await diagramShot(a.page);

    const s = await serve(['examples/shop-orders.yaml']);
    try {
      const v = await offlinePage(b, { allow: s.url });
      await v.page.goto(s.url + 'g/' + s.graphs[0]!.id);
      await ready(v.page);
      expect(v.blocked).toEqual([]);
      expect(v.errors).toEqual([]);
      const served = await diagramShot(v.page);
      expect(pixelRatio(built, served)).toBeLessThan(0.001);
    } finally { await s.stop(); }
  });

  it('re-lays out after a filter change with elkjs inlined, still offline', async () => {
    const a = await offlinePage(b);
    await a.page.goto('file://' + tmp + 'shop.html');
    await ready(a.page);
    const before = await a.page.locator('#g .node').count();
    await a.page.click('#n_dlq');
    await a.page.waitForFunction(n => document.querySelectorAll('#g .node').length !== n, before);
    expect(await a.page.locator('#g [data-b="dlq_place_order"], #g [data-b="dlq_refund"]').count()).toBe(0);
    expect(a.blocked).toEqual([]);
    expect(a.errors).toEqual([]);
  });

  it('with --elk cdn, an offline page dims filtered nodes instead of re-laying out', async () => {
    expect(build('examples/shop-orders.yaml', tmp + 'shop-cdn.html', ['--elk', 'cdn']).code).toBe(0);
    const html = readFileSync(tmp + 'shop-cdn.html', 'utf8');
    expect(html).toContain('https://cdn.jsdelivr.net');
    expect(html.length).toBeLessThan(readFileSync(tmp + 'shop.html', 'utf8').length - 1_000_000);
    const a = await offlinePage(b);
    await a.page.goto('file://' + tmp + 'shop-cdn.html');
    await ready(a.page);
    expect(a.blocked).toEqual([]);
    await a.page.click('#more summary');
    await a.page.click('#f_types_lambda');
    await a.page.waitForSelector('#g .node.off');
    expect(a.blocked.length).toBe(1); // the CDN request, refused by the offline browser
  });
});

describe('7 · serve re-renders a reference-sized graph within 1 second of a save', () => {
  it('reloads after a save', async () => {
    const file = tmp + 'big.yaml';
    const text = bigGraph(5);
    writeFileSync(file, text);
    const g = parse(text);
    expect(g.nodes.length).toBeGreaterThanOrEqual(106);
    expect(g.edges.length).toBeGreaterThanOrEqual(168);
    const s = await serve([file]);
    try {
      const v = await offlinePage(b, { allow: s.url });
      await v.page.goto(s.url + 'g/' + s.graphs[0]!.id);
      await ready(v.page);
      const first = await v.page.evaluate(() => document.documentElement.dataset.ready);
      for (let round = 0; round < 3; round++) {
        const name = `Renamed ${round}`;
        const t0 = Date.now();
        writeFileSync(file, text.replace('Shop order pipeline', name));
        await v.page.waitForFunction(n => document.querySelector('h1')?.textContent === n, name, { timeout: 5_000 });
        const ms = Date.now() - t0;
        expect(ms, `round ${round}: ${ms} ms`).toBeLessThan(1000);
      }
      expect(await v.page.evaluate(() => document.documentElement.dataset.ready)).not.toBe(first);
      expect(v.errors).toEqual([]);
    } finally { await s.stop(); }
  });
});

describe('8 · a graph with errors', () => {
  it('build exits non-zero and prints the check report', () => {
    const r = build('fixtures/render/broken.yaml', tmp + 'broken.html');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('fixtures/render/broken.yaml:11:19: error unknown-node');
  });

  it('serve shows the errors and keeps the last valid render', async () => {
    const file = tmp + 'edit.yaml';
    copyFileSync(root + 'examples/shop-orders.yaml', file);
    const s = await serve([file]);
    try {
      const v = await offlinePage(b, { allow: s.url });
      await v.page.goto(s.url + 'g/' + s.graphs[0]!.id);
      await ready(v.page);
      const nodes = await v.page.locator('#g .node').count();
      writeFileSync(file, readFileSync(file, 'utf8').replace('{from: customer, to: checkout_api', '{from: customer, to: nowhere'));
      await v.page.waitForSelector('#report:not([hidden])');
      await expect.poll(() => v.page.locator('#report').textContent()).toContain('error unknown-node');
      expect(await v.page.locator('#report').textContent()).toContain('showing the last valid version');
      expect(await v.page.locator('#g .node').count()).toBe(nodes);
      // fixing the file brings the render back
      copyFileSync(root + 'examples/shop-orders.yaml', file);
      await v.page.waitForSelector('#report[hidden]', { state: 'attached' });
    } finally { await s.stop(); }
  });
});

describe('9 · screenshots match their golden files, light and dark', () => {
  for (const dark of [false, true]) {
    it(dark ? 'dark' : 'light', async () => {
      const a = await offlinePage(b, { dark });
      await a.page.goto('file://' + tmp + 'shop.html');
      await ready(a.page);
      const shot = await a.page.screenshot({ fullPage: true });
      const r = compareGolden(shot, `${root}test/golden/shop-orders-${dark ? 'dark' : 'light'}.png`);
      expect(r.ratio).toBeLessThan(0.002);
    });
  }
});

describe('10 · names with HTML and script tags render as plain text', () => {
  const check = async (page: import('playwright').Page, errors: string[]) => {
    expect(errors).toEqual([]);
    expect(await page.locator('#app script, #app img, #app iframe, #app style, #app em, #app u, #app h1 h1, #g foreignObject').count()).toBe(0);
    expect(await page.locator('#notes li').first().textContent()).toBe('<b>bold</b> note');
    expect(await page.locator('h1').textContent()).toBe('<img src=x onerror=alert(1)> title');
    expect(await page.locator('#g [data-n="a"] .nm').allTextContents()).toEqual(["<script>alert('a')</script>"]);
    await page.click('#g [data-n="a"]');
    expect(await page.locator('#info h2').textContent()).toBe("<script>alert('a')</script>");
    expect(await page.locator('#info').textContent()).toContain('<img src=x onerror=alert(2)>');
    await page.hover('#g [data-n="b"]');
    expect(await page.locator('#tip').textContent()).toContain("</text><script>alert('b')</script><text>");
    expect(await page.evaluate('window.__xss')).toBeUndefined();
  };
  it('in a built page', async () => {
    expect(build('fixtures/render/html-names.yaml', tmp + 'html.html').code).toBe(0);
    const a = await offlinePage(b);
    await a.page.addInitScript('window.alert = m => { window.__xss = m }');
    await a.page.goto('file://' + tmp + 'html.html');
    await ready(a.page);
    await check(a.page, a.errors);
  });
  it('in serve', async () => {
    const s = await serve(['fixtures/render/html-names.yaml']);
    try {
      const v = await offlinePage(b, { allow: s.url });
      await v.page.addInitScript('window.alert = m => { window.__xss = m }');
      await v.page.goto(s.url + 'g/' + s.graphs[0]!.id);
      await ready(v.page);
      await check(v.page, v.errors);
    } finally { await s.stop(); }
  });
  it('in a rendered SVG', () => {
    expect(cli(['render', 'fixtures/render/html-names.yaml', '--svg', tmp + 'html.svg']).code).toBe(0);
    const svg = readFileSync(tmp + 'html.svg', 'utf8');
    expect(svg).not.toMatch(/<script|<img|<iframe|<style>\*/);
    expect(svg).toContain('&lt;script&gt;alert(&#39;a&#39;)&lt;/script&gt;');
  });
});
