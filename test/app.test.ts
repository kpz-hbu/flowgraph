// Renderer behaviour beyond criteria 6 to 10: render --png, serve security and API, deep links, keyboard,
// the mobile drawer, and dropping or pasting a graph into serve.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { Browser, Page } from 'playwright';
import { PNG } from 'pngjs';
import { cli, root } from './helpers.ts';
import { launch, offlinePage, ready, serve, type Served } from './browser.ts';

const tmp = root + 'test/.tmp/app/';
const shop = readFileSync(root + 'examples/shop-orders.yaml', 'utf8');
let b: Browser;
let s: Served;
beforeAll(async () => {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  b = await launch();
  s = await serve(['examples/shop-orders.yaml']);
});
afterAll(async () => { await s?.stop(); await b?.close(); });

/** A raw HTTP request, so Host, Origin and sec-fetch-site can be set freely. */
function raw(path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const u = new URL(s.url);
  return new Promise<{ status: number; body: string }>((ok, fail) => {
    const req = request({ host: u.hostname, port: u.port, path, method: opts.method ?? 'GET', headers: { host: u.host, ...opts.headers } }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => ok({ status: res.statusCode!, body }));
    });
    req.on('error', fail);
    req.end(opts.body);
  });
}

async function open(path: string, o: { width?: number; height?: number } = {}) {
  const v = await offlinePage(b, { allow: s.url, ...o });
  await v.page.goto(s.url + path.replace(/^\//, ''));
  await ready(v.page);
  return v;
}
const selected = (p: Page) => p.locator('#g .node.sel').evaluateAll(els => els.map(e => (e as SVGElement).dataset.n));

describe('render --png', () => {
  it('writes a PNG of the reported size, light and dark', () => {
    const shots: PNG[] = [];
    for (const dark of [false, true]) {
      const out = tmp + `shop-${dark ? 'dark' : 'light'}.png`;
      const r = cli(['render', 'examples/shop-orders.yaml', '--png', out, ...(dark ? ['--dark'] : [])]);
      expect(r.code, r.stderr).toBe(0);
      const info = r.json() as { width: number; height: number };
      const png = PNG.sync.read(readFileSync(out));
      expect([png.width, png.height]).toEqual([info.width, info.height]);
      shots.push(png);
    }
    // not blank, and the two themes differ
    const colours = new Set<number>();
    for (let i = 0; i < shots[0]!.data.length; i += 4 * 97) colours.add(shots[0]!.data.readUInt32BE(i));
    expect(colours.size).toBeGreaterThan(20);
    expect(Buffer.compare(shots[0]!.data, shots[1]!.data)).not.toBe(0);
  });
  it('--scale 2 doubles the pixel size', () => {
    const r = cli(['render', 'examples/shop-orders.yaml', '--png', tmp + 'shop-2x.png', '--scale', '2']);
    expect(r.code, r.stderr).toBe(0);
    const info = r.json() as { width: number; height: number };
    const png = PNG.sync.read(readFileSync(tmp + 'shop-2x.png'));
    expect([png.width, png.height]).toEqual([info.width * 2, info.height * 2]);
  });
});

describe('serve security checks', () => {
  it('accepts its own Host and Origin', async () => {
    expect((await raw('/api/graphs')).status).toBe(200);
    expect((await raw('/api/graphs', { headers: { origin: s.url.replace(/\/$/, ''), 'sec-fetch-site': 'same-origin' } })).status).toBe(200);
  });
  it('rejects another Host with 421 (DNS rebinding)', async () => {
    expect((await raw('/api/graphs', { headers: { host: 'evil.example:80' } })).status).toBe(421);
    expect((await raw('/', { headers: { host: 'evil.example' } })).status).toBe(421);
  });
  it('rejects another Origin and cross-site requests with 403', async () => {
    expect((await raw('/api/graphs', { headers: { origin: 'http://evil.example' } })).status).toBe(403);
    expect((await raw('/api/graphs', { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/yaml' }, body: shop })).status).toBe(403);
    expect((await raw('/api/graphs', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
  });
  it('rejects a POST that is not YAML or JSON with 415', async () => {
    for (const ct of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      expect((await raw('/api/graphs', { method: 'POST', headers: { 'content-type': ct }, body: shop })).status, ct).toBe(415);
    }
    expect((await raw('/api/graphs', { method: 'POST', body: shop })).status).toBe(415);
  });
  it('sends security headers', async () => {
    const r = await fetch(s.url + 'g/');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('POST /api/graphs', () => {
  it('returns an id and a /g/{id} link, and lists the graph', async () => {
    const text = shop.replace('Shop order pipeline', 'Posted shop');
    const r = await raw('/api/graphs', { method: 'POST', headers: { 'content-type': 'application/yaml' }, body: text });
    expect(r.status).toBe(201);
    const res = JSON.parse(r.body) as { id: string; link: string; ok: boolean };
    expect(res.id).toMatch(/^[0-9a-f]{8}$/);
    expect(res.link).toBe('/g/' + res.id);
    const all = JSON.parse((await raw('/api/graphs')).body) as { id: string; title: string }[];
    expect(all.find(g => g.id === res.id)?.title).toBe('Posted shop');
    const v = await open(res.link);
    expect(await v.page.locator('h1').textContent()).toBe('Posted shop');
    await v.page.close();
  });
  it('posting the same text again gives the same id', async () => {
    const post = async () => JSON.parse((await raw('/api/graphs', { method: 'POST', headers: { 'content-type': 'application/yaml' }, body: shop })).body).id as string;
    expect(await post()).toBe(await post());
  });
  it('?id= replaces a posted graph, and an open page reloads', async () => {
    const first = JSON.parse((await raw('/api/graphs', { method: 'POST', headers: { 'content-type': 'application/yaml' }, body: shop.replace('Shop order pipeline', 'Version 1') })).body) as { id: string };
    const v = await open('/g/' + first.id);
    expect(await v.page.locator('h1').textContent()).toBe('Version 1');
    const json = JSON.stringify({ ...(await (await fetch(s.url + 'api/graphs/' + first.id)).json()).graph, meta: { title: 'Version 2' } });
    const r = await raw('/api/graphs?id=' + first.id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: json });
    expect(r.status).toBe(201);
    expect(JSON.parse(r.body).id).toBe(first.id);
    await v.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Version 2');
    await v.page.close();
  });
  it('an invalid graph returns 422 with its check report', async () => {
    const r = await raw('/api/graphs', { method: 'POST', headers: { 'content-type': 'application/yaml' }, body: shop.replace('{from: customer, to: checkout_api', '{from: customer, to: nowhere') });
    expect(r.status).toBe(422);
    const res = JSON.parse(r.body) as { ok: boolean; report: { errors: { code: string; line: number }[] } };
    expect(res.ok).toBe(false);
    expect(res.report.errors[0]).toMatchObject({ code: 'unknown-node' });
  });
});

describe('hash deep links', () => {
  it('#n=<base id> selects the component and highlights every place it appears', async () => {
    const v = await open(`/g/${s.graphs[0]!.id}#n=orders`);
    await v.page.waitForSelector('#g .node.sel');
    const places = await v.page.locator('#g .node[data-b="orders"]').count();
    expect(places).toBeGreaterThan(2);
    expect(await v.page.locator('#g .node[data-b="orders"].on').count()).toBe(places);
    expect(await v.page.locator('#info h2').textContent()).toBe('shop-orders');
    expect(await v.page.locator('#info').textContent()).toContain('Every place this component appears');
    await v.page.close();
  });
  it('#n=<copy id> selects that copy, and selecting updates the hash', async () => {
    const v = await open(`/g/${s.graphs[0]!.id}`);
    const copy = await v.page.locator('#g .node[data-b="orders"]').evaluateAll(els => els.map(e => (e as SVGElement).dataset.n!).find(id => id !== 'orders')!);
    await v.page.goto(`${s.url}g/${s.graphs[0]!.id}#n=${encodeURIComponent(copy)}`);
    await ready(v.page);
    await v.page.waitForSelector('#g .node.sel');
    expect(await selected(v.page)).toEqual([copy]);
    await v.page.click('#g [data-n="place_order"]');
    expect(new URL(v.page.url()).hash).toBe('#n=place_order');
    await v.page.close();
  });
  it('works in a built page too', async () => {
    expect(cli(['build', 'examples/shop-orders.yaml', '-o', tmp + 'shop.html']).code).toBe(0);
    const a = await offlinePage(b);
    await a.page.goto('file://' + tmp + 'shop.html#n=take_payment');
    await ready(a.page);
    await a.page.waitForSelector('#g .node.sel');
    expect(await selected(a.page)).toEqual(['take_payment']);
    expect(a.errors).toEqual([]);
  });
});

describe('keyboard', () => {
  it('nodes are tab stops; Enter selects, Escape clears', async () => {
    const v = await open(`/g/${s.graphs[0]!.id}`);
    const p = v.page;
    expect(await p.locator('#g .node[tabindex="0"]').count()).toBe(await p.locator('#g .node').count());
    // tab from the last toolbar control into the diagram
    await p.focus('#legBtn');
    let focused: string | undefined;
    for (let i = 0; i < 10 && !focused; i++) {
      await p.keyboard.press('Tab');
      focused = await p.evaluate(() => (document.activeElement as SVGElement | null)?.closest?.('.node') ? (document.activeElement as SVGElement).dataset.n : undefined);
    }
    expect(focused).toBeTruthy();
    // focus is visible
    expect(await p.evaluate(() => getComputedStyle(document.activeElement!.querySelector('rect')!).strokeWidth)).toBe('2.5px');
    await p.keyboard.press('Enter');
    expect(await selected(p)).toEqual([focused]);
    await expect.poll(() => p.locator('#info').isVisible()).toBe(true);
    await p.keyboard.press('Escape');
    expect(await selected(p)).toEqual([]);
    expect(await p.locator('#info').isHidden()).toBe(true);
    // Enter in the search box moves to the first match
    await p.fill('#q', 'TakePayment');
    await p.press('#q', 'Enter');
    expect(await selected(p)).toEqual(['take_payment']);
    await p.close();
  });
});

describe('mobile', () => {
  it('at 390 px the details drawer is a bottom sheet', async () => {
    const v = await open(`/g/${s.graphs[0]!.id}`, { width: 390, height: 844 });
    const p = v.page;
    expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390); // the page itself does not scroll sideways
    await p.locator('#g [data-n="place_order"]').dispatchEvent('click');
    await expect.poll(() => p.locator('#info').isVisible()).toBe(true);
    const r = (await p.locator('#info').boundingBox())!;
    expect(r.x).toBe(0);
    expect(r.width).toBe(390);
    expect(Math.round(r.y + r.height)).toBe(844);
    expect(r.height).toBeLessThanOrEqual(844 * 0.55 + 1);
    expect(v.errors).toEqual([]);
    await p.close();
  });
});

describe('drop and paste', () => {
  const dropFile = (p: Page, text: string, name: string) => p.evaluate(([text, name]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([text!], name!, { type: 'application/yaml' }));
    dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
    dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [text, name]);

  it('a dropped file is checked by the server and shown', async () => {
    const v = await open(`/g/${s.graphs[0]!.id}`);
    await dropFile(v.page, shop.replace('Shop order pipeline', 'Dropped shop'), 'dropped.yaml');
    await v.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Dropped shop');
    expect(new URL(v.page.url()).pathname).toMatch(/^\/g\/[0-9a-f]{8}$/);
    expect(await v.page.locator('#graphs option').allTextContents()).toContain('Dropped shop');
    expect(v.errors).toEqual([]);
    await v.page.close();
  });
  it('pasted YAML is shown; pasting into the search box is not intercepted', async () => {
    const v = await open(`/g/${s.graphs[0]!.id}`);
    const paste = (text: string, target: string) => v.page.evaluate(([text, target]) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', text!);
      document.querySelector(target!)!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [text, target]);
    await paste(shop.replace('Shop order pipeline', 'Not pasted'), '#q');
    await paste(shop.replace('Shop order pipeline', 'Pasted shop'), 'body');
    await v.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Pasted shop');
    expect(await v.page.locator('#graphs option').allTextContents()).not.toContain('Not pasted');
    await v.page.close();
  });
  it('a dropped graph with errors shows the report', async () => {
    const v = await open(`/g/${s.graphs[0]!.id}`);
    await dropFile(v.page, shop.replace('Shop order pipeline', 'Broken drop').replace('{from: customer, to: checkout_api', '{from: customer, to: nowhere'), 'broken.yaml');
    await v.page.waitForSelector('#report:not([hidden])');
    expect(await v.page.locator('#report').textContent()).toContain('unknown-node');
    await v.page.close();
  });
});

describe('live graph', () => {
  it('serve parts/ graph.yaml started before either exists shows each file as it is written, and reloads on save', async () => {
    const dir = tmp + 'live/';
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    const live = await serve(['parts/', 'graph.yaml'], dir);
    try {
      expect(live.graphs).toEqual([]);
      const v = await offlinePage(b, { allow: live.url });
      await v.page.goto(live.url);
      await v.page.waitForSelector('#empty');
      // the agent writes its first partial file
      mkdirSync(dir + 'parts');
      writeFileSync(dir + 'parts/checkout.part.yaml', readFileSync(root + 'fixtures/merge/checkout.part.yaml'));
      await v.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Shop data flow', undefined, { timeout: 5000 });
      expect(new URL(v.page.url()).pathname).toBe('/g/parts-checkout-part');
      // a second step saves the file again
      writeFileSync(dir + 'parts/checkout.part.yaml', readFileSync(root + 'fixtures/merge/checkout.part.yaml', 'utf8').replace('title: Shop data flow', 'title: Shop data flow, step 2'));
      await v.page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Shop data flow, step 2', undefined, { timeout: 5000 });
      // the merged graph appears in the switcher
      writeFileSync(dir + 'graph.yaml', shop);
      await expect.poll(async () => (await (await fetch(live.url + 'api/graphs')).json()).map((g: { source: string }) => g.source).sort(), { timeout: 5000 }).toEqual(['graph.yaml', 'parts/checkout.part.yaml']);
      await expect.poll(() => v.page.locator('#graphs option').allTextContents(), { timeout: 5000 }).toContain('Shop order pipeline');
      expect(v.errors).toEqual([]);
    } finally { await live.stop(); }
  });
});
