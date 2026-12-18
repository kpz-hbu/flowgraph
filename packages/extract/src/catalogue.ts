// The AWS catalogue, a data file: resource types to node types, link sources to edge kinds, SDK and IAM names.
import data from './catalogue.json' with { type: 'json' };
import type { KindDef, TypeDef } from '@flowgraph/core';

export interface ResourceSpec { type: string; dead_letter_type?: string; name: string; key: string }
export interface SamEventSpec { kind: string; source: 'property' | 'api' | 'bus' | 'external'; property?: string; implicit?: string; implicit_type?: string; name?: string }
export interface SdkSpec { type: string | null; kind: string; params: string[]; iam: string }
export interface PolicyTemplate { param: string; type: string | null; actions: string[] }

export interface Catalogue {
  provider: string;
  node_types: Record<string, TypeDef>;
  edge_kinds: Record<string, KindDef>;
  resources: Record<string, ResourceSpec>;
  ignored: Record<string, string>;
  sam_events: Record<string, SamEventSpec>;
  arn_services: Record<string, { type: string; key: string }>;
  sdk: Record<string, SdkSpec>;
  sdk_aliases: Record<string, string[]>;
  policy_templates: Record<string, PolicyTemplate>;
  env_placeholders: { parameters: string; pseudo: Record<string, string> };
  secret_names: string;
}

export const catalogue = data as unknown as Catalogue;
