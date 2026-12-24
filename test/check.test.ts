import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { checkText } from '@flowgraph/core';
import { cli, read, root } from './helpers.ts';

describe('check fixtures: each check has a failing fixture', () => {
  const dir = root + 'fixtures/check/';
  for (const f of readdirSync(dir).filter(f => f.endsWith('.yaml'))) {
    const text = readFileSync(dir + f, 'utf8');
    const [, code, line, col] = /^# expect: (\S+) (\d+):(\d+)/.exec(text)!;
    it(`${f} reports ${code} at ${line}:${col}`, () => {
      const r = checkText(text, f);
      const d = [...r.errors, ...r.warnings].find(d => d.code === code);
      expect(d, JSON.stringify([...r.errors, ...r.warnings])).toBeDefined();
      expect([d!.line, d!.column]).toEqual([Number(line), Number(col)]);
      expect(d!.file).toBe(f);
      if (d!.severity === 'error') expect(r.ok).toBe(false);
    });
  }
});

describe('valid graphs', () => {
  it('examples/shop-orders.yaml passes with no errors or warnings', () => {
    const r = checkText(read('examples/shop-orders.yaml'), 'shop');
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
  it('accepts JSON and reports JSON positions', () => {
    const g = JSON.stringify({ schema: 'flowgraph/v1', types: { l: { label: 'L' } }, kinds: { c: { label: 'C' } }, groups: [{ id: 'm', title: 'M' }], nodes: [{ id: 'a', type: 'l', name: 'A' }], edges: [{ from: 'a', to: 'zz', kind: 'c' }] }, null, 2);
    const r = checkText(g, 'g.json');
    const line = g.split('\n').findIndex(l => l.includes('"zz"')) + 1;
    expect(r.errors.map(e => [e.code, e.line])).toEqual([['unknown-node', line]]);
  });
});

describe('flowgraph check CLI', () => {
  it('prints JSON and exits 0 for a valid graph', () => {
    const r = cli(['check', 'examples/shop-orders.yaml']);
    expect(r.code).toBe(0);
    expect(r.json().ok).toBe(true);
  });
  it('exits 1 and prints file:line:col for errors', () => {
    const r = cli(['check', 'fixtures/check/unknown-node.yaml', '--text']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('fixtures/check/unknown-node.yaml:21:19: error unknown-node');
  });
  it('exits 2 without a file', () => {
    expect(cli(['check']).code).toBe(2);
  });
});

describe('argument parsing', () => {
  it('a boolean flag before a path leaves the path positional', () => {
    const r = cli(['check', '--text', 'examples/shop-orders.yaml']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('0 errors, 0 warnings');
  });
});
