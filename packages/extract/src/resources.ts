// resources <template>: each resource with logical id, type, physical name, key, node type and key properties.
import { catalogue } from './catalogue.ts';
import { isObj, Template, type Evidence, type Json, type Obj } from './template.ts';
import { roleGrants, type Grant } from './access.ts';

export interface ResourceRow {
  logical_id: string;
  type: string;
  line: number;
  /** Node type from the catalogue; null when the catalogue does not map this type. */
  node_type: string | null;
  /** Why this resource is not a node, for ignored types. */
  ignored?: string;
  implicit?: boolean;
  physical_name: string | null;
  key: string | null;
  /** The node to write, when the resource becomes one. */
  node?: {
    id: string; type: string | null; name: string; key: string | null;
    resource: { provider: string; type: string; stack: string; logical_id: string; physical_name?: string };
    evidence: Evidence[];
  };
  properties: Obj;
}

export interface ResourcesReport {
  template: string; repo: string; commit?: string; format: 'sam' | 'cloudformation'; stack: string;
  parameters: { name: string; default?: Json; placeholder: string }[];
  resources: ResourceRow[];
  /** An exported IAM role also lists its grants, so a function in another repository that imports the role gets them. */
  exports: { name: string; logical_id?: string; key?: string; line: number; grants?: Grant[] }[];
  errors: string[];
}

/** Properties worth reading, by resource type; values are rendered to text. */
const KEY_PROPS: Record<string, string[]> = {
  'AWS::Lambda::Function': ['Runtime', 'Handler', 'Code'],
  'AWS::Serverless::Function': ['Runtime', 'Handler', 'CodeUri'],
  'AWS::DynamoDB::Table': ['StreamSpecification', 'KeySchema'],
  'AWS::Serverless::SimpleTable': ['PrimaryKey'],
  'AWS::SQS::Queue': ['FifoQueue', 'VisibilityTimeout'],
  'AWS::Serverless::StateMachine': ['DefinitionUri', 'Type'],
  'AWS::StepFunctions::StateMachine': ['StateMachineType'],
  'AWS::Serverless::Api': ['StageName'],
};

export function render(t: Template, v: Json | undefined): Json {
  if (v == null || typeof v !== 'object') return v ?? null;
  const s = t.str(v);
  if (s !== undefined) return s;
  if (Array.isArray(v)) return v.map(x => render(t, x));
  const fn = Object.keys(v)[0];
  if (Object.keys(v).length === 1 && fn && (fn === 'Ref' || fn.startsWith('Fn::'))) { const r = t.refOf(v); return r ? `<${r.logical_id ?? r.name}>` : `<${fn}>`; }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, render(t, x)]));
}

export function resources(t: Template): ResourcesReport {
  const rows: ResourceRow[] = [];
  const all: [string, string, number, boolean][] = [
    ...Object.keys(t.resources).map(id => [id, t.typeOf(id) ?? '', t.resourceLine(id), false] as [string, string, number, boolean]),
    ...[...t.implicit].map(([id, x]) => [id, x.type, x.line, true] as [string, string, number, boolean]),
  ];
  for (const [id, type, line, implicit] of all) {
    const node_type = t.nodeType(id);
    const ignored = catalogue.ignored[type];
    const physical = t.physicalName(id);
    const key = t.key(id);
    const props = t.props(id);
    const row: ResourceRow = {
      logical_id: id, type, line, node_type, ...(ignored ? { ignored } : {}), ...(implicit ? { implicit: true } : {}),
      physical_name: physical, key,
      properties: Object.fromEntries((KEY_PROPS[type] ?? []).filter(k => props[k] !== undefined).map(k => [k, render(t, props[k])])),
    };
    if (!ignored) {
      row.node = {
        id: t.nodeId(id), type: node_type, name: physical ?? id, key,
        resource: { provider: catalogue.provider, type, stack: t.stack, logical_id: id, ...(physical ? { physical_name: physical } : {}) },
        evidence: [t.evidence(line)],
      };
    }
    rows.push(row);
  }
  const outputs = isObj(t.doc.Outputs) ? t.doc.Outputs : {};
  const exports = Object.entries(outputs).flatMap(([k, o]) => {
    if (!isObj(o) || !isObj(o.Export)) return [];
    const name = t.str(o.Export.Name);
    if (!name) return [];
    const r = t.refOf(o.Value);
    const role = r?.logical_id && t.typeOf(r.logical_id) === 'AWS::IAM::Role' ? roleGrants(t, r.logical_id) : undefined;
    return [{ name, ...(r?.logical_id ? { logical_id: r.logical_id } : {}), ...(r?.key ? { key: r.key } : {}), line: t.line(outputs, k), ...(role ? { grants: role } : {}) }];
  });
  const parameters = Object.entries(t.parameters).map(([name, p]) => {
    const def = isObj(p) ? p.Default : undefined;
    return { name, ...(def !== undefined ? { default: def } : {}), placeholder: t.str({ Ref: name }) ?? `<${name}>` };
  });
  return { template: t.path, repo: t.repo.repo, ...(t.repo.commit ? { commit: t.repo.commit } : {}), format: t.sam ? 'sam' : 'cloudformation', stack: t.stack, parameters, resources: rows, exports, errors: t.errors };
}

