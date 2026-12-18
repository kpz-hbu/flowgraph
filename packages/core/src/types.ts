// flowgraph/v1 source types, as read from a graph file after check.

export type Color = string | { light: string; dark: string };
export type CrossGroup = 'ref' | 'link' | 'hide';
export type Role = 'compute' | 'store' | 'queue' | 'bus' | 'dead_letter' | 'external';
export type Confidence = 'declared' | 'inferred' | 'assumed';

export interface TypeDef {
  label: string;
  short?: string;
  description?: string;
  icon?: string;
  color?: Color;
  role?: Role;
  copy?: 'single' | 'per_use';
  attach?: 'none' | 'owner';
  cross_group?: CrossGroup;
}

export interface KindDef {
  label: string;
  description?: string;
  line?: 'solid' | 'dashed' | 'dotted';
  color?: Color;
  triggers?: boolean;
  failure?: boolean;
  cross_group?: CrossGroup;
}

export interface GroupDef {
  id: string;
  title: string;
  short?: string;
  arrange?: 'stack' | 'row';
}

export type When = Record<string, string | string[]>;
export interface GroupRule { when?: When; group: string }

export interface LabelPart {
  field?: 'label';
  attr?: string;
  join?: string;
  prefix?: string;
  suffix?: string;
  kinds?: string[];
}
export interface LabelMode { id: string; title: string; parts: LabelPart[] }

export interface ViewSettings {
  edge_labels?: { default?: string; modes: LabelMode[] };
  quick_filters?: { id: string; title: string; when: When }[];
  stats?: { type: string; label: string }[];
}

export interface LayoutSettings {
  elk?: Record<string, string>;
  elk_row?: Record<string, string>;
}

export interface Evidence {
  repo: string;
  commit?: string;
  path: string;
  line?: number;
  source: 'template' | 'code' | 'config' | 'docs';
  quote?: string;
}

export interface Resource {
  provider: string;
  type: string;
  stack?: string;
  logical_id?: string;
  physical_name?: string;
}

export interface NodeDef {
  id: string;
  type: string;
  name: string;
  description?: string;
  tags?: Record<string, string>;
  group?: string;
  icon?: string;
  copy?: 'single' | 'per_use';
  split_by?: 'channel';
  key?: string;
  resource?: Resource;
  evidence?: Evidence[];
  subflow?: unknown;
}

export interface EdgeDef {
  id?: string;
  from: string;
  to: string;
  kind: string;
  label?: string;
  spine?: boolean;
  channel?: string;
  cross_group?: CrossGroup;
  attrs?: Record<string, string | string[]>;
  confidence?: Confidence;
  evidence?: Evidence[];
}

export interface Target {
  repo: string;
  ref?: string;
  commit: string;
  url?: string;
  include?: string[];
  exclude?: string[];
}

export interface Meta {
  title?: string;
  description?: string;
  source?: string;
  as_of?: string;
  notes?: string[];
  part?: boolean;
  assumptions?: { id: string; text: string; affects: string[] }[];
  extraction?: {
    targets: Target[];
    tools: Record<string, string>;
    time?: string;
    coverage: { resources_seen: number; resources_mapped: number; gaps: number };
    gaps?: { repo?: string; path?: string; resource?: string; text: string }[];
  };
}

export interface SourceGraph {
  schema: 'flowgraph/v1';
  meta?: Meta;
  icons?: string;
  types: Record<string, TypeDef>;
  kinds: Record<string, KindDef>;
  groups: GroupDef[];
  group_rules?: GroupRule[];
  view?: ViewSettings;
  layout?: LayoutSettings;
  nodes: NodeDef[];
  edges: EdgeDef[];
}

/** Key used for edges in assumptions, diffs and tests. */
export const edgeKey = (e: { from: string; to: string }): string => `${e.from}>${e.to}`;
