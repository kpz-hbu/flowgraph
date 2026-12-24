// code-refs language plugins. Each reads handler source as text and reports AWS SDK call sites; nothing is run.
import { catalogue } from '../catalogue.ts';
import { python } from './python.ts';
import { javascript } from './javascript.ts';

export interface SdkCall {
  line: number;
  /** Catalogue SDK service id: dynamodb, s3, sqs, sns, eventbridge, lambda, sfn, kinesis. */
  service: string;
  /** Operation in API form: PutItem, SendMessage, PutEvents … */
  operation: string;
  /** The variable the call is made on. */
  client: string;
  /** The argument that names the resource, and where its value comes from. */
  resource: { param: string; expr: string; env?: string; literal?: string } | null;
  /** Set when the call is a wrapper class built on a resource (--sdk-wrapper); its operations are not known. */
  via?: string;
}

/** Wrapper library module (`ervive2_lib_ddb_helper`) to the catalogue service its classes call. */
export type Wrappers = Record<string, string>;

export interface CodePlugin {
  id: string;
  /** Lambda runtimes this plugin reads, e.g. /^python/. */
  runtimes: RegExp;
  extensions: string[];
  scan(text: string, wrappers?: Wrappers): SdkCall[];
}

export const plugins: CodePlugin[] = [python, javascript];
export const pluginFor = (runtime: string | null, file?: string) =>
  plugins.find(p => (runtime && p.runtimes.test(runtime)) || (file && p.extensions.some(e => file.endsWith(e))));

/** SDK package or client name (dynamodb, client-sqs, events …) to the catalogue service id. */
export function serviceOf(name: string): string | undefined {
  const n = name.toLowerCase();
  return Object.entries(catalogue.sdk_aliases).find(([, names]) => names.includes(n))?.[0];
}

export const lineAt = (text: string, offset: number) => text.slice(0, offset).split('\n').length;

/** Text inside the parentheses that open at `open`, which must index a '('. */
export function balanced(text: string, open: number): string {
  let depth = 0, quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return text.slice(open + 1, i); }
  }
  return text.slice(open + 1);
}

/** Blanks out comments, keeping offsets and line numbers. */
export function stripComments(text: string, style: 'hash' | 'c'): string {
  let out = '', quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) { out += c; if (c === '\\') { out += text[i + 1] ?? ''; i++; } else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; continue; }
    const lineComment = style === 'hash' ? c === '#' : c === '/' && text[i + 1] === '/';
    if (lineComment) { while (i < text.length && text[i] !== '\n') { out += ' '; i++; } out += text[i] ?? ''; continue; }
    if (style === 'c' && c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
      continue;
    }
    out += c;
  }
  return out;
}

export const pascal = (s: string) => s.replace(/(^|_)([a-z0-9])/g, (_m, _u, c: string) => c.toUpperCase());
