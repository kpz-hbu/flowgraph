// Builds the bundled Inter subset (assets/fonts/*.woff2) and its metrics (packages/core/src/metrics.json).
// Text is measured from these metrics in the CLI and the page, and drawn with the same font files.
// Run: node scripts/build-fonts.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const fontkit = require('fontkit');
const subsetFont = require('subset-font');
const root = fileURLToPath(new URL('..', import.meta.url));

const ranges: [number, number][] = [[0x20, 0x7e], [0xa0, 0xff], [0x2010, 0x2027], [0x2030, 0x203a], [0x2190, 0x2199], [0x2122, 0x2122], [0x20ac, 0x20ac], [0x2212, 0x2212], [0x26a0, 0x26a0], [0x2713, 0x2715]];
const cps: number[] = [];
for (const [a, b] of ranges) for (let c = a; c <= b; c++) cps.push(c);
const weights: Record<string, string> = { 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold' };

mkdirSync(root + 'assets/fonts', { recursive: true });
// 700 is only used for headings, which are never measured
const metrics: Record<string, { upm: number; adv: Record<string, number>; kern: Record<string, number> }> = {};
for (const [w, name] of Object.entries(weights)) {
  const src = readFileSync(root + `node_modules/inter-ui/web/Inter-${name}.woff2`);
  const font = fontkit.create(src);
  const chars = cps.filter(c => font.hasGlyphForCodePoint(c));
  const text = String.fromCodePoint(...chars);
  const sub: Buffer = await subsetFont(src, text, { targetFormat: 'woff2' });
  writeFileSync(root + `assets/fonts/inter-${w}.woff2`, sub);
  const adv: Record<string, number> = {};
  for (const c of chars) adv[c.toString(36)] = font.layout(String.fromCodePoint(c), ['kern']).advanceWidth;
  // pair kerning: the difference between a pair's laid-out width and its two advances
  const kern: Record<string, number> = {};
  for (const a of chars) for (const b of chars) {
    const d = font.layout(String.fromCodePoint(a, b), ['kern']).advanceWidth - adv[a.toString(36)]! - adv[b.toString(36)]!;
    if (d) kern[a.toString(36) + ',' + b.toString(36)] = d;
  }
  if (w !== '700') metrics[w] = { upm: font.unitsPerEm, adv, kern };
  console.log(`inter-${w}: ${chars.length} chars, ${Object.keys(kern).length} kern pairs, ${sub.length} bytes`);
}
writeFileSync(root + 'packages/core/src/metrics.json', JSON.stringify({ font: 'Inter 4.001 (inter-ui 4.1.1, OFL)', weights: metrics }));
