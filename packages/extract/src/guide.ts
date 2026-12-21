// The authoring guide printed by `flowgraph schema`: how an extracted flowgraph/v1 file is written.
export const guide = `# Writing an extracted flowgraph/v1 file

One file per repository while extracting (a partial file, \`meta.part: true\`), then one merged \`graph.yaml\`.

## Skeleton

\`\`\`yaml
schema: flowgraph/v1
meta:
  title: <system> data flow
  source: CloudFormation and SAM templates and handler code at the pinned commits
  part: true                       # partial files only; merge removes it
  extraction:
    targets: [{repo: <name>, ref: <branch or tag>, commit: <commit SHA, 7 to 64 hex characters>, url: <https URL, optional>}]
    tools: {flowgraph: <version>}
    coverage: {resources_seen: <n>, resources_mapped: <n>, gaps: <n>}   # from flowgraph coverage
    gaps: [{repo: <name>, path: <file>, resource: <LogicalId>, text: <why it is not drawn>}]
  assumptions: [{id: a1, text: <what is assumed and why>, affects: [<from>><to>]}]
icons: aws
types: {...}    # copy all of the catalogue's node_types, plus a type for each resource type it does not map
kinds: {...}    # copy all of the catalogue's edge_kinds
groups: [{id: main, title: "Main journey", arrange: stack}, {id: side, title: "Other entry points", arrange: row}, {id: err, title: "Errors & alerts", arrange: row}]
group_rules: [{when: {area: errors}, group: err}, {group: main}]
nodes: [...]
edges: [...]
\`\`\`

## Nodes

| Field | Rule |
| --- | --- |
| \`id\` | snake_case of the logical id (\`OrdersTable\` -> \`orders_table\`), so a rerun gives the same ids. \`resources\` and \`links\` print it. |
| \`type\` | The catalogue node type that \`resources\` prints as \`node_type\`. A resource type the catalogue does not map needs a type you define in \`types\`. |
| \`name\` | The template physical name, with account ids as \`<acct>\` and environment names as \`<env>\`. If CloudFormation generates the name, the logical id. |
| \`key\` | The provider-wide identity \`resources\` prints, for example \`aws:dynamodb:table:shop-<env>-orders\`. \`merge\` joins nodes with the same key. |
| \`resource\` | \`{provider, type, stack, logical_id, physical_name}\`, required when the node comes from a template. |
| \`evidence\` | At least one \`{repo, commit, path, line, source, quote}\`. \`source\` is template, code, config or docs. |
| \`group\` | Optional; otherwise the first matching \`group_rules\` entry. |

A resource defined in another repository is still a node in this partial file, with the same \`key\` the other repository gives it, evidence from where this repository refers to it (an environment variable, a grant, an ARN), and a \`resource\` with only \`provider\`, \`type\` and \`physical_name\`: its stack and logical id are not known here. \`merge\` joins it to the defining node. Systems outside every target (a schedule, an email subscriber, a SAM event source) are nodes of type \`external\` with a \`key\` such as \`external:schedule:<stack>/<LogicalId>\`. \`links\` and \`code-refs\` print a ready node for every endpoint they find under \`external[].node\`; copy it. Write one yourself, in the same form, only for an outside system no tool names, with an \`assumed\` edge.

## Edges

| Field | Rule |
| --- | --- |
| \`from\`, \`to\`, \`kind\` | Node ids and a kind from \`kinds\`. Copy \`links[].edge\` and \`code-refs\` \`inferred[].edge\` as they are; the items' own \`from\` and \`to\` are endpoint descriptions, not edge fields. |
| \`label\` | Short: an event pattern, an operation, a route. Leave it out when it would be empty. |
| \`confidence\` | \`declared\` when a template states the link (\`links\` output), \`inferred\` when an IAM grant, an environment variable and an SDK call agree (\`code-refs\` output), \`assumed\` otherwise. Required on every edge. |
| \`evidence\` | At least one entry; an inferred edge cites all three signals. |
| \`spine\` | Only on a write into a store whose stream or event starts the next step. |
| \`channel\` | With \`split_by: channel\` on a bus, to draw one bus node per event type. |

An \`assumed\` edge needs a \`meta.assumptions\` entry whose \`affects\` names it as \`from>to\`.

## Checks

\`flowgraph check <file>\` reports schema, semantic and extraction-rule errors with line and column. \`flowgraph coverage <file> <scan.json>…\` lists every template resource that is neither in the graph nor explained by a \`meta.extraction.gaps\` entry.
`;
