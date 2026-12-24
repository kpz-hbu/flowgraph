// M6 end to end: fixtures/e2e/ holds the parts and graph a separate agent wrote from fixtures/cfn/shop-* by following
// only skill/SKILL.md. The recorded graph must still pass check and coverage, merge must rebuild it from its parts,
// and the built page must open offline and draw the same diagram as serve.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Browser } from 'playwright';
import { checkText, transform } from '@flowgraph/core';
import { cli, read, root } from './helpers.ts';
import { diagramShot, launch, offlinePage, pixelRatio, ready, serve } from './browser.ts';

const tmp = root + 'test/.tmp/e2e/';
const graph = 'fixtures/e2e/graph.yaml';
let b: Browser;
beforeAll(async () => { rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true }); b = await launch(); });
afterAll(async () => { await b?.close(); });

describe('M6 · the extracted fixture graph', () => {
  it('draws both rule DLQs of the merged bus as tags under it', () => {
    const v = transform(checkText(read(graph), graph).graph!);
    expect(v.tags.shop_bus).toEqual(['receipt_rule_dlq', 'fulfilment_rule_dlq']);
    expect(v.nodes.filter(n => n.base.endsWith('_rule_dlq')).map(n => n.drawn)).toEqual(['tag', 'tag']);
  });
  it('passes check with no errors or warnings', () => {
    const r = cli(['check', graph]);
    expect(r.json()).toMatchObject({ errors: [], warnings: [] });
    expect(r.code).toBe(0);
  });

  it('merge rebuilds it from its parts', () => {
    const parts = readdirSync(root + 'fixtures/e2e/parts').sort().map(f => 'fixtures/e2e/parts/' + f);
    expect(cli(['merge', ...parts, '-o', tmp + 'graph.yaml']).code).toBe(0);
    expect(readFileSync(tmp + 'graph.yaml', 'utf8')).toBe(readFileSync(root + graph, 'utf8'));
  });

  it('coverage explains every resource of the fixture repositories, and its counts match', () => {
    const scans = ['shop-checkout', 'shop-fulfilment', 'shop-ops'].map(r => {
      const f = tmp + r + '.scan.json';
      writeFileSync(f, cli(['scan', 'fixtures/cfn/' + r]).stdout);
      return f;
    });
    const r = cli(['coverage', graph, ...scans]);
    expect(r.json()).toMatchObject({ ok: true, unexplained: [], counts_match: true, resources_seen: 30, resources_mapped: 30, gaps: 2 });
    expect(r.code).toBe(0);
  });

  it('builds a page that opens offline and matches serve', async () => {
    expect(cli(['build', graph, '-o', tmp + 'graph.html']).code).toBe(0);
    const a = await offlinePage(b);
    await a.page.goto('file://' + tmp + 'graph.html');
    await ready(a.page);
    expect(await a.page.locator('#g .node').count()).toBeGreaterThan(20);
    expect(a.blocked).toEqual([]);
    expect(a.errors).toEqual([]);
    const built = await diagramShot(a.page);

    const s = await serve([graph]);
    try {
      const v = await offlinePage(b, { allow: s.url });
      await v.page.goto(s.url + 'g/' + s.graphs[0]!.id);
      await ready(v.page);
      expect(v.blocked).toEqual([]);
      expect(v.errors).toEqual([]);
      expect(pixelRatio(built, await diagramShot(v.page))).toBeLessThan(0.001);
    } finally { await s.stop(); }
  });
});
