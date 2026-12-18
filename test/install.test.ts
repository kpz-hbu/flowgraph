// Install story: the packed package runs from dist/ without the TypeScript sources, and installs the skill.
import { beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { cli, root } from './helpers.ts';

const tmp = root + 'test/.tmp/install/';
const pkg = tmp + 'package/';
const run = (args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync(process.execPath, [pkg + 'dist/flowgraph.js', ...args], { cwd: tmp, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 << 20 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};
let files: string[] = [];
interface Pack { filename: string; files: { path: string }[] }

beforeAll(() => {
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  // the prepare script, which npm runs when it installs from GitHub; then pack without running it again
  const b = spawnSync('npm', ['run', 'prepare'], { cwd: root, encoding: 'utf8' });
  expect(b.status, b.stderr).toBe(0);
  const p = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', tmp, '--json'], { cwd: root, encoding: 'utf8' });
  expect(p.status, p.stderr).toBe(0);
  // npm 10 prints an array, npm 11 an object keyed by package name
  const out = JSON.parse(p.stdout) as Pack[] | Record<string, Pack>;
  const info = Array.isArray(out) ? out : Object.values(out);
  files = info[0]!.files.map(f => f.path);
  expect(spawnSync('tar', ['-xzf', tmp + info[0]!.filename, '-C', tmp]).status).toBe(0);
  // the dependency npm installs next to it
  mkdirSync(pkg + 'node_modules', { recursive: true });
  symlinkSync(root + 'node_modules/elkjs', pkg + 'node_modules/elkjs');
}, 120_000);

describe('the packed package', () => {
  it('holds dist, data and the skill, and nothing private or from the sources', () => {
    for (const f of ['dist/flowgraph.js', 'dist/runtime/static.js', 'dist/runtime/app.js', 'dist/runtime/page.css', 'schema/flowgraph.schema.json', 'themes/default.css', 'icons/aws/icons.json', 'assets/fonts/inter-400.woff2', 'assets/fonts/LICENSE.txt', 'skill/SKILL.md', 'skill/AGENTS.md', 'README.md', 'package.json'])
      expect(files, f).toContain(f);
    expect(files.filter(f => /^(packages|private|test|fixtures|scripts)\//.test(f))).toEqual([]);
  });
  it('runs check, build and the extractor tools with plain Node', () => {
    expect(JSON.parse(run(['--version']).stdout)).toEqual({ flowgraph: '1.0.0' });
    expect(run(['check', root + 'examples/shop-orders.yaml']).code).toBe(0);
    const b = run(['build', root + 'examples/shop-orders.yaml', '-o', tmp + 'shop.html']);
    expect(b.code, b.stderr).toBe(0);
    expect(cli(['build', 'examples/shop-orders.yaml', '-o', tmp + 'shop-src.html']).code).toBe(0);
    expect(readFileSync(tmp + 'shop.html', 'utf8')).toBe(readFileSync(tmp + 'shop-src.html', 'utf8'));
    const l = run(['links', root + 'fixtures/cfn/shop-checkout/template.yaml', '--root', root + 'fixtures/cfn/shop-checkout']);
    expect(JSON.parse(l.stdout).links.length).toBe(8);
  });
  it('skill install copies skill/ into ~/.kiro/skills/flowgraph, and never overwrites a changed file without --force', () => {
    const home = tmp + 'home/';
    mkdirSync(home);
    const r = run(['skill', 'install'], { HOME: home });
    expect(r.code, r.stderr).toBe(0);
    const dir = home + '.kiro/skills/flowgraph/';
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: true, agent: 'kiro', written: ['AGENTS.md', 'SKILL.md'] });
    expect(readFileSync(dir + 'SKILL.md', 'utf8')).toBe(readFileSync(root + 'skill/SKILL.md', 'utf8'));
    expect(readFileSync(dir + 'SKILL.md', 'utf8')).toMatch(/^---\nname: flowgraph\ndescription: /);
    expect(JSON.parse(run(['skill', 'install'], { HOME: home }).stdout).unchanged).toEqual(['AGENTS.md', 'SKILL.md']);
    writeFileSync(dir + 'SKILL.md', 'my notes');
    expect(run(['skill', 'install'], { HOME: home }).code).toBe(1);
    expect(readFileSync(dir + 'SKILL.md', 'utf8')).toBe('my notes');
    expect(JSON.parse(run(['skill', 'install', '--force'], { HOME: home }).stdout).replaced).toEqual(['SKILL.md']);
    expect(readdirSync(dir).sort()).toEqual(['AGENTS.md', 'SKILL.md']);
    expect(run(['skill', 'install', '--agent', 'other'], { HOME: home }).code).toBe(2);
    expect(existsSync(home + '.kiro/skills/other')).toBe(false);
  });
});

describe('skill text', () => {
  it('AGENTS.md is SKILL.md as a section, and up to date', async () => {
    const { agentsSection } = await import('../scripts/build-skill.ts');
    expect(readFileSync(root + 'skill/AGENTS.md', 'utf8')).toBe(agentsSection(readFileSync(root + 'skill/SKILL.md', 'utf8')));
  });
  it('names every extractor command, and tells the agent to start serve first', () => {
    const s = readFileSync(root + 'skill/SKILL.md', 'utf8');
    for (const c of ['schema', 'scan', 'resources', 'links', 'access', 'code-refs', 'sfn', 'merge', 'check', 'coverage', 'diff']) expect(s, c).toContain(`flowgraph ${c}`);
    expect(s).toContain('flowgraph serve parts/ graph.yaml');
    expect(s.indexOf('flowgraph serve parts/ graph.yaml')).toBeLessThan(s.indexOf('### 1 · Pin'));
  });
});
