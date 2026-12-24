#!/usr/bin/env node
// flowgraph CLI: renderer commands (check, build, serve, render) and the extractor tools.
import { readFileSync } from 'node:fs';
import { checkText } from '@flowgraph/core';
import pkg from '../package.json' with { type: 'json' };

/** Recorded in meta.extraction.tools. */
export const VERSION: string = pkg.version;

export interface Args { _: string[]; flags: Record<string, string | boolean | string[]> }

/** Flags that never take a value, so `serve --open graphs/` keeps `graphs/` as a path. */
export const BOOLEAN_FLAGS = new Set(['open', 'dark', 'text', 'force', 'allow-remote']);

export function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      let v: string | boolean = true;
      if (eq > 0) v = a.slice(eq + 1);
      else if (!BOOLEAN_FLAGS.has(k) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('-')) v = argv[++i]!;
      const prev = out.flags[k];
      out.flags[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, String(v)] : [String(prev), String(v)];
    } else if (a === '-o') out.flags.o = argv[++i] ?? '';
    else out._.push(a);
  }
  return out;
}

export class UsageError extends Error {}

type Command = { usage: string; run: (a: Args) => Promise<number> | number };
const commands: Record<string, Command> = {};
export function register(name: string, c: Command) { commands[name] = c; }

register('check', {
  usage: 'check <graph> [--text]   Schema, semantic and extraction-rule errors and warnings',
  run(a) {
    const file = a._[0];
    if (!file) throw new UsageError('check needs a graph file');
    const r = checkText(readFileSync(file, 'utf8'), file);
    if (a.flags.text) {
      for (const d of [...r.errors, ...r.warnings]) process.stdout.write(`${d.file}:${d.line}:${d.column}: ${d.severity} ${d.code}: ${d.message}${d.path ? ` (${d.path})` : ''}\n`);
      process.stdout.write(`${r.errors.length} errors, ${r.warnings.length} warnings\n`);
    } else {
      const { graph: _g, ...report } = r;
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    }
    return r.ok ? 0 : 1;
  },
});

export async function main(argv: string[]): Promise<number> {
  await import('./commands.ts');
  const [name, ...rest] = argv;
  if (name === '--version' || name === 'version') { process.stdout.write(JSON.stringify({ flowgraph: VERSION }) + '\n'); return 0; }
  const c = name ? commands[name] : undefined;
  if (!c) {
    const help = [...Object.values(commands).map(c => '  flowgraph ' + c.usage), '  flowgraph --version'].join('\n');
    process.stderr.write(`usage:\n${help}\n`);
    return name && name !== 'help' && name !== '--help' ? 2 : 0;
  }
  try {
    return await c.run(parseArgs(rest));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(JSON.stringify({ error: msg }) + '\n');
    return e instanceof UsageError ? 2 : 1;
  }
}

// run directly from source (node packages/cli/src/main.ts); the installed CLI starts from bin.ts
if (/[\\/]main\.ts$/.test(process.argv[1] ?? '')) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
