// Step Functions definitions: states, and the resource each task calls.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { catalogue } from './catalogue.ts';
import { asArray, DEFAULT_BUS, endFromArn, evidenceAt, externalEnd, isObj, parseLines, relPath, repoFor, Template, type End, type Evidence, type Json, type Obj, type Repo } from './template.ts';

export interface TaskState {
  name: string;
  /** Path through Parallel branches and Map processors, e.g. Fan/0/SaveItem. */
  path: string;
  type: string;
  resource?: string;
  service?: string;
  action?: string;
  param?: string;
  value?: string;
  target: End | null;
  /** Edge kind a link to the target gets. */
  kind?: string;
  line: number;
  evidence: Evidence;
}

export interface Definition { def: Obj; subs: Obj; line: (o: unknown, key?: string) => number; evidence: (line: number) => Evidence; source: string }

/** Finds a state machine's definition in a template: Definition, DefinitionString, or a local DefinitionUri file. */
export function definitionOf(t: Template, id: string): Definition | { gap: string } {
  const p = t.props(id);
  const subs: Obj = isObj(p.DefinitionSubstitutions) ? { ...p.DefinitionSubstitutions } : {};
  const here = { line: (o: unknown, k?: string) => t.line(o, k), evidence: (l: number) => t.evidence(l) };
  if (isObj(p.Definition)) return { def: p.Definition, subs, ...here, source: t.path };
  const ds = p.DefinitionString;
  if (ds !== undefined) {
    const line = t.line(p, 'DefinitionString');
    let text: string | undefined, vars: Obj = {};
    if (typeof ds === 'string') text = ds;
    else if (isObj(ds) && 'Fn::Sub' in ds) {
      const arg = ds['Fn::Sub'];
      text = typeof arg === 'string' ? arg : Array.isArray(arg) && typeof arg[0] === 'string' ? arg[0] : undefined;
      if (Array.isArray(arg) && isObj(arg[1])) vars = arg[1];
    } else if (isObj(ds) && 'Fn::Join' in ds) text = t.str(ds);
    if (text === undefined) return { gap: 'DefinitionString is built in a way the extractor cannot read' };
    // ${Res}, ${Res.Attr}, parameters and pseudo parameters become substitutions, like DefinitionSubstitutions
    for (const m of text.matchAll(/\$\{([^}!][^}]*)\}/g)) {
      const name = m[1]!;
      if (name in vars || name in subs) continue;
      const dot = name.indexOf('.');
      subs[name] = dot > 0 && !name.startsWith('AWS::') ? { 'Fn::GetAtt': [name.slice(0, dot), name.slice(dot + 1)] } : { Ref: name };
    }
    Object.assign(subs, vars);
    try {
      const def = JSON.parse(text) as Json;
      if (!isObj(def)) return { gap: 'DefinitionString is not a JSON object' };
      return { def, subs, line: () => line, evidence: here.evidence, source: t.path };
    } catch { return { gap: 'DefinitionString is not valid JSON' }; }
  }
  const uri = p.DefinitionUri;
  if (typeof uri === 'string') {
    const file = resolve(dirname(t.abs), uri);
    if (!existsSync(file)) return { gap: `DefinitionUri ${uri} is not in the repository` };
    const parsed = parseLines(readFileSync(file, 'utf8'), uri);
    if (!isObj(parsed.doc)) return { gap: `DefinitionUri ${uri} is not a state machine definition` };
    const path = relPath(t.repo, file);
    const text = readFileSync(file, 'utf8').split(/\r?\n/);
    return { def: parsed.doc, subs, line: (o, k) => parsed.lines.of(o, k) ?? 1, evidence: l => evidenceAt(t.repo, path, text, l, 'template', s => t.scrub(s)), source: path };
  }
  if (uri !== undefined) return { gap: 'DefinitionUri points at S3, outside the repository' };
  return { gap: 'state machine has no definition' };
}

/** A placeholder other than <env>, <acct> and <region> means the name is not known. */
const UNKNOWN = /<(?!env>|acct>|region>)[^>]+>/;
const KIND_BY_SERVICE: Record<string, string> = Object.fromEntries(Object.values(catalogue.sdk).map(s => [s.iam, s.kind]));
const TYPE_BY_SERVICE: Record<string, string | null> = Object.fromEntries(Object.values(catalogue.sdk).map(s => [s.iam, s.type]));
const PARAM: Record<string, string> = { lambda: 'FunctionName', sqs: 'QueueUrl', sns: 'TopicArn', dynamodb: 'TableName', events: 'EventBusName', states: 'StateMachineArn', s3: 'Bucket', kinesis: 'StreamName' };

/** Every Task state, recursing into Parallel branches and Map processors. */
export function tasks(d: Definition, t?: Template): TaskState[] {
  const out: TaskState[] = [];
  const resolveText = (v: Json | undefined): { text?: string; end: End | null } => {
    if (v == null) return { end: null };
    if (isObj(v)) return t ? { text: t.str(v), end: t.refOf(v) } : { end: null };
    if (typeof v !== 'string') return { text: String(v), end: null };
    const whole = /^\$\{([^}]+)\}$/.exec(v);
    if (whole && whole[1]! in d.subs) { const sv = d.subs[whole[1]!]!; return t ? { text: t.str(sv), end: t.refOf(sv) } : { text: v, end: null }; }
    const text = v.replace(/\$\{([^}]+)\}/g, (_m, n: string) => (t && n in d.subs ? t.str(d.subs[n]) ?? `<${n}>` : `<${n}>`));
    return { text, end: t ? t.refOf(text) : endFromArn(text) };
  };
  const walk = (states: Json | undefined, prefix: string) => {
    if (!isObj(states)) return;
    for (const [name, s] of Object.entries(states)) {
      if (!isObj(s)) continue;
      const path = prefix ? `${prefix}/${name}` : name;
      if (s.Type === 'Parallel') asArray(s.Branches).forEach((b, i) => { if (isObj(b)) walk(b.States, `${path}/${i}`); });
      if (s.Type === 'Map') { const proc = isObj(s.ItemProcessor) ? s.ItemProcessor : isObj(s.Iterator) ? s.Iterator : null; if (proc) walk(proc.States, path); }
      if (s.Type !== 'Task') continue;
      const line = d.line(s, 'Resource') ?? d.line(states, name);
      const r = resolveText(s.Resource);
      const resource = r.text ?? (typeof s.Resource === 'string' ? s.Resource : undefined);
      const params = isObj(s.Parameters) ? s.Parameters : isObj(s.Arguments) ? s.Arguments : {};
      let service: string | undefined, action: string | undefined, param: string | undefined, value: string | undefined, target: End | null = null;
      const m = resource ? /^arn:[^:]*:states:::([a-z0-9-]+):([A-Za-z0-9]+)(?::([A-Za-z0-9]+))?/.exec(resource) : null;
      if (m) {
        [service, action] = m[1] === 'aws-sdk' ? [m[2]!, m[3]!] : [m[1]!, m[2]!];
        if (service === 'eventbridge') service = 'events';
        if (service === 'sfn') service = 'states';
        param = PARAM[service];
        let raw: Json | undefined = param ? params[param] : undefined;
        if (service === 'events') { const e0 = asArray(params.Entries)[0]; raw = isObj(e0) ? e0.EventBusName : undefined; }
        if (raw === undefined && param) raw = params[param + '.$'] as Json | undefined;
        const rv = resolveText(raw);
        value = rv.text;
        target = rv.end;
        if (!target && service === 'events' && raw === undefined) target = DEFAULT_BUS;
        if (!target && value && !value.startsWith('$') && !UNKNOWN.test(value)) {
          const type = TYPE_BY_SERVICE[service];
          if (type) target = externalEnd(type, service === 'sqs' ? value.split('/').pop()! : value);
        }
      } else if (resource) {
        // a bare ARN: an activity, or a Lambda function called directly
        service = /^arn:[^:]*:([a-z0-9-]+):/.exec(resource)?.[1] ?? (r.end?.type === 'lambda' ? 'lambda' : undefined);
        action = service === 'lambda' ? 'invoke' : undefined;
        value = resource;
        target = r.end;
      }
      out.push({
        name, path, type: 'Task', resource, service, action, param, value, target,
        kind: service ? KIND_BY_SERVICE[service] ?? 'invocation_or_api_call' : undefined,
        line, evidence: d.evidence(line),
      });
    }
  };
  walk(d.def.States, '');
  return out;
}

export interface SfnReport { source: string; repo: string; commit?: string; states: number; tasks: TaskState[]; gap?: string }

/** sfn <definition file> or sfn <template> --id <LogicalId>. */
export function sfn(file: string, opts: { id?: string; root?: string; repo?: string; commit?: string } = {}): SfnReport {
  const repo: Repo = repoFor(file, opts);
  const parsed = parseLines(readFileSync(file, 'utf8'), file);
  const doc = parsed.doc;
  if (isObj(doc) && isObj(doc.Resources)) {
    const t = new Template(file, repo);
    const ids = Object.keys(t.resources).filter(id => /StepFunctions::StateMachine|Serverless::StateMachine/.test(t.typeOf(id) ?? ''));
    const id = opts.id ?? (ids.length === 1 ? ids[0] : undefined);
    if (!id || !ids.includes(id)) throw new Error(`name the state machine with --id; this template has ${ids.join(', ') || 'none'}`);
    const d = definitionOf(t, id);
    if ('gap' in d) return { source: t.path, repo: repo.repo, commit: repo.commit, states: 0, tasks: [], gap: d.gap };
    return { source: d.source, repo: repo.repo, commit: repo.commit, states: countStates(d.def.States), tasks: tasks(d, t) };
  }
  if (!isObj(doc) || !isObj(doc.States)) throw new Error(`${file} is neither a template nor a state machine definition`);
  const path = relPath(repo, resolve(file));
  const text = readFileSync(file, 'utf8').split(/\r?\n/);
  const d: Definition = { def: doc, subs: {}, line: (o, k) => parsed.lines.of(o, k) ?? 1, evidence: l => evidenceAt(repo, path, text, l, 'template'), source: path };
  return { source: path, repo: repo.repo, commit: repo.commit, states: countStates(doc.States), tasks: tasks(d) };
}

function countStates(states: Json | undefined): number {
  if (!isObj(states)) return 0;
  let n = 0;
  for (const s of Object.values(states)) {
    n++;
    if (!isObj(s)) continue;
    for (const b of asArray(s.Branches)) if (isObj(b)) n += countStates(b.States);
    const proc = isObj(s.ItemProcessor) ? s.ItemProcessor : isObj(s.Iterator) ? s.Iterator : null;
    if (proc) n += countStates(proc.States);
  }
  return n;
}
