// flowgraph skill install: copies the agent instructions (skill/) to where the agent loads skills.
// Only kiro-cli for now: ~/.kiro/skills/flowgraph/.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { ROOT } from './assets.ts';
import { register, UsageError } from './main.ts';

const AGENTS: Record<string, () => string> = { kiro: () => join(homedir(), '.kiro', 'skills', 'flowgraph') };

function files(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter(f => statSync(join(dir, f)).isFile()).sort();
}

register('skill', {
  usage: 'skill install [--agent kiro] [--dir <folder>] [--force]   Install the extraction skill for an agent (~/.kiro/skills/flowgraph)',
  run(a) {
    if (a._[0] !== 'install') throw new UsageError('usage: flowgraph skill install [--agent kiro] [--dir <folder>] [--force]');
    const agent = typeof a.flags.agent === 'string' ? a.flags.agent : 'kiro';
    if (!AGENTS[agent]) throw new UsageError(`--agent must be one of: ${Object.keys(AGENTS).join(', ')}`);
    const dir = resolve(typeof a.flags.dir === 'string' ? a.flags.dir : AGENTS[agent]());
    const src = join(ROOT, 'skill');
    const list = files(src);
    // a file someone changed is never overwritten without --force
    const changed = list.filter(f => existsSync(join(dir, f)) && readFileSync(join(dir, f), 'utf8') !== readFileSync(join(src, f), 'utf8'));
    if (changed.length && !a.flags.force) throw new Error(`${dir} has different versions of ${changed.join(', ')}; rerun with --force to replace them`);
    const written: string[] = [], unchanged: string[] = [];
    for (const f of list) {
      const to = join(dir, f), text = readFileSync(join(src, f), 'utf8');
      if (existsSync(to) && readFileSync(to, 'utf8') === text) { unchanged.push(f); continue; }
      mkdirSync(join(to, '..'), { recursive: true });
      writeFileSync(to, text);
      written.push(f);
    }
    process.stdout.write(JSON.stringify({ ok: true, agent, dir, written, unchanged, replaced: changed, source: relative(process.cwd(), src) || '.' }, null, 2) + '\n');
    return 0;
  },
});
