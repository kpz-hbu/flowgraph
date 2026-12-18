// Browser and server helpers for the renderer acceptance tests. No network: every non-local request is aborted.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import { root } from './helpers.ts';

export const launch = () => chromium.launch();

/** A page that may only load file: URLs and the given local origin; every other request fails and is recorded. */
export async function offlinePage(b: Browser, opts: { width?: number; height?: number; dark?: boolean; allow?: string } = {}) {
  const page = await b.newPage({ viewport: { width: opts.width ?? 1440, height: opts.height ?? 900 }, colorScheme: opts.dark ? 'dark' : 'light', reducedMotion: 'reduce' });
  const blocked: string[] = [];
  const errors: string[] = [];
  await page.route('**/*', r => {
    const u = r.request().url();
    if (u.startsWith('file:') || u.startsWith('data:') || (opts.allow && u.startsWith(opts.allow))) return r.continue();
    blocked.push(u);
    return r.abort();
  });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', d => { errors.push('dialog: ' + d.message()); void d.dismiss(); });
  return { page, blocked, errors };
}

export async function ready(page: Page, timeout = 15_000) {
  await page.waitForSelector('html[data-ready]', { timeout });
  await page.evaluate('document.fonts.ready');
}

export interface Served { url: string; proc: ChildProcess; stop: () => Promise<void>; graphs: { id: string; link: string; ok: boolean }[] }
export async function serve(args: string[], cwd = root): Promise<Served> {
  const proc = spawn(process.execPath, [root + 'packages/cli/src/main.ts', 'serve', '--port', '0', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  proc.stderr!.on('data', d => { err += d; });
  const line = await new Promise<string>((ok, fail) => {
    let out = '';
    proc.stdout!.on('data', d => { out += d; const i = out.indexOf('\n'); if (i >= 0) ok(out.slice(0, i)); });
    proc.once('exit', c => fail(new Error(`serve exited ${c}: ${err}`)));
    setTimeout(() => fail(new Error('serve did not start: ' + err)), 20_000);
  });
  const info = JSON.parse(line) as { url: string; graphs: Served['graphs'] };
  return { url: info.url, graphs: info.graphs, proc, stop: () => new Promise(ok => { proc.once('exit', () => ok()); proc.kill('SIGTERM'); }) };
}

/** Compares a screenshot with its golden file; a missing golden (or UPDATE_GOLDEN=1) is written and passes. */
export function compareGolden(png: Buffer, goldenPath: string, maxRatio = 0.002): { ratio: number; created: boolean } {
  if (!existsSync(goldenPath) || process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(dirname(goldenPath), { recursive: true });
    writeFileSync(goldenPath, png);
    return { ratio: 0, created: true };
  }
  const r = pixelRatio(png, readFileSync(goldenPath));
  if (r > maxRatio) writeFileSync(goldenPath.replace(/\.png$/, '.actual.png'), png);
  return { ratio: r, created: false };
}

/** Share of pixels that differ; images of different size count as entirely different. */
export function pixelRatio(a: Buffer, b: Buffer): number {
  const A = PNG.sync.read(a), B = PNG.sync.read(b);
  if (A.width !== B.width || A.height !== B.height) return 1;
  const diff = pixelmatch(A.data, B.data, undefined, A.width, A.height, { threshold: 0.1 });
  return diff / (A.width * A.height);
}

/** Screenshot of the diagram alone, with the sticky toolbar out of the way. */
export async function diagramShot(page: Page): Promise<Buffer> {
  await page.evaluate("document.querySelector('.bar').style.position = 'static'; scrollTo(0, 0)");
  return page.locator('#g').screenshot();
}
