// scan <repo>: infrastructure files by format. CloudFormation and SAM templates are parsed later; everything else
// (a CDK app with nothing synthesized, Terraform, Serverless Framework, Pulumi …) is listed as unsupported, with a reason.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';
import { asArray, isObj, parseLines, relPath, repoFor, type Repo } from './template.ts';

export type Format = 'sam' | 'cloudformation' | 'state-machine' | 'unsupported';
export interface ScanFile {
  path: string; format: Format; tool?: string; via?: string; resources?: number; reason?: string;
  /** Environment names the template spells literally inside a name (`shop-prod-orders`): pass them with --env. */
  env_names?: string[];
}
export interface ScanReport {
  repo: string; root: string; commit?: string;
  files: ScanFile[];
  counts: Record<Format, number>;
  /** Folders skipped as build output or dependencies. */
  skipped: string[];
  /** Every template's env_names: give them to resources, links and access as --env. */
  env_names: string[];
}

/** Common environment names, joined to a name by - _ / or . on at least one side. */
const ENV_WORD = '(?:dev|develop|development|test|qa|uat|stage|staging|preprod|prod|production|nonprod|sandbox)';
const ENV_IN_NAME = new RegExp(`(?<![A-Za-z0-9])${ENV_WORD}(?=[-_/.][A-Za-z0-9])|(?<=[A-Za-z0-9][-_/.])${ENV_WORD}(?![A-Za-z0-9])`, 'gi');

/** Literal environment names in a template's values, ignoring comment lines. */
export function envNamesIn(text: string): string[] {
  const out = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(#|\/\/)/.test(line)) continue;
    const value = line.replace(/^\s*(-\s*)?("[^"]*"|[^:"]*):\s*/, '');
    for (const m of value.matchAll(ENV_IN_NAME)) out.add(m[0].toLowerCase());
  }
  return [...out].sort();
}

const SKIP = new Set(['node_modules', '.git', '.aws-sam', '__pycache__', '.venv', 'venv', 'dist', 'build', '.terraform', '.serverless']);
const MAX_BYTES = 5 * 1024 * 1024;

function classify(abs: string, inCdkOut: boolean): ScanFile['format'] | null | { format: 'sam' | 'cloudformation'; resources: number; env_names: string[] } {
  const ext = extname(abs).toLowerCase();
  if (!['.yaml', '.yml', '.json', '.template'].includes(ext) || statSync(abs).size > MAX_BYTES) return null;
  const text = readFileSync(abs, 'utf8');
  if (!/Resources|States|AWSTemplateFormatVersion/.test(text)) return null;
  const { doc } = parseLines(text, abs);
  if (!isObj(doc)) return null;
  if (isObj(doc.Resources) && Object.values(doc.Resources).some(r => isObj(r) && typeof r.Type === 'string' && /^(AWS|Custom|Alexa)::/.test(r.Type))) {
    const sam = asArray(doc.Transform).some(t => typeof t === 'string' && t.startsWith('AWS::Serverless'));
    return { format: sam ? 'sam' : 'cloudformation', resources: Object.keys(doc.Resources).length, env_names: envNamesIn(text) };
  }
  if (!inCdkOut && isObj(doc.States) && typeof doc.StartAt === 'string') return 'state-machine';
  return null;
}

export function scan(path: string, opts: { repo?: string; commit?: string } = {}): ScanReport {
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`${path} is not a folder`);
  const repo: Repo = repoFor(path, { root: path, ...opts });
  const files: ScanFile[] = [];
  const skipped: string[] = [];
  const cdkApps: string[] = [];
  const walk = (d: string) => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const abs = join(d, e.name);
      const rel = relPath(repo, abs);
      if (e.isDirectory()) {
        if (SKIP.has(e.name)) { skipped.push(rel); continue; }
        walk(abs);
        continue;
      }
      if (!e.isFile()) continue;
      const inCdkOut = rel.split('/').includes('cdk.out');
      if (e.name === 'cdk.json') { cdkApps.push(dirname(abs)); continue; }
      if (/\.tf(\.json)?$/.test(e.name)) { files.push({ path: rel, format: 'unsupported', tool: 'terraform', reason: 'Terraform is not read by the extractor' }); continue; }
      if (/^serverless\.(ya?ml|json|ts|js)$/.test(e.name)) { files.push({ path: rel, format: 'unsupported', tool: 'serverless-framework', reason: 'Serverless Framework files are not read; a packaged CloudFormation template would be' }); continue; }
      if (/^Pulumi\.ya?ml$/.test(e.name)) { files.push({ path: rel, format: 'unsupported', tool: 'pulumi', reason: 'Pulumi programs are not run' }); continue; }
      let c: ReturnType<typeof classify>;
      try { c = classify(abs, inCdkOut); } catch { c = null; }
      if (!c) continue;
      if (typeof c === 'string') files.push({ path: rel, format: c });
      else files.push({ path: rel, format: c.format, resources: c.resources, ...(inCdkOut ? { via: 'cdk.out' } : {}), ...(c.env_names.length ? { env_names: c.env_names } : {}) });
    }
  };
  walk(repo.root);
  // a CDK app is read through its committed cdk.out; without one it is a gap
  for (const app of cdkApps) {
    const out = join(app, 'cdk.out');
    const synthesized = files.some(f => f.via === 'cdk.out' && (repo.root + sep + f.path.split('/').join(sep)).startsWith(out + sep));
    if (!synthesized) files.push({ path: relPath(repo, join(app, 'cdk.json')), format: 'unsupported', tool: 'cdk', reason: 'CDK app with no synthesized cdk.out committed; CDK apps are never run' });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const counts = { sam: 0, cloudformation: 0, 'state-machine': 0, unsupported: 0 } as Record<Format, number>;
  for (const f of files) counts[f.format]++;
  return { repo: repo.repo, root: relative(process.cwd(), repo.root).split(sep).join('/') || '.', ...(repo.commit ? { commit: repo.commit } : {}), files, counts, skipped, env_names: [...new Set(files.flatMap(f => f.env_names ?? []))].sort() };
}

