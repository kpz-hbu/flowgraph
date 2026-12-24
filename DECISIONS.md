# Decisions

Each entry says what was decided, why, and what would change it. The owner can override any of them.

## Open questions from the task (defaults)

1. **Repository.** This repository (`https://github.com/kpz-hbu/flowgraph`). It is public, so it holds no internal project names, no internal reference data and no paths outside the repository. The original page, its graph and the tests that compare against them live in a git-ignored `private/` folder on the owner's machine; `vitest` runs `private/test/` when that folder exists.
2. **Handler languages for `code-refs`.** Python (boto3) and JavaScript/TypeScript (AWS SDK v3), behind a per-language plugin interface (`packages/extract/src/code/`). *Why:* the most common Lambda runtimes; the handler languages of the first target are not confirmed.
3. **Repository access.** The tools take local paths only. Cloning is the calling agent's job.
4. **elkjs in built pages.** `--elk inline` by default, `--elk cdn` opt-in.
5. **CDK.** CDK apps are never run. A committed `cdk.out` folder is read as plain CloudFormation; otherwise the app is a gap.

## Answers to the decision questions

The owner accepted every recommendation.

| # | Decision |
| --- | --- |
| Q1 | Edge label modes are declared in the file: `view.edge_labels.modes[]`, each a list of `parts` (`field: label` or `attr`, with `join`, `prefix`, `suffix`, `kinds`); the first part that gives text is the label. Without the section the menu offers All and None. |
| Q2 | The "Show" row comes from `view.quick_filters[]` (`when` matches type, role, group or any tag). Every type, group and confidence is also filterable in a "More filters" panel; edge kinds stay in the toolbar as in the original page. |
| Q3 | "Trace full path" is kept, off by default. |
| Q4 | The first group in `groups[]` is the primary group. A reference copy reads "in ‹group short› ↗"; `short` defaults to the title. |
| Q5 | `arrange: stack` gives a section its own row; `arrange: row` places it beside the previous row section, wrapping when the row would be wider than the widest section so far. This reproduces the original page's placement. |
| Q6 | `types[].description`, `kinds[].description`; the page shows "Edge types" and `meta.notes` below the diagram, as the original page does. |
| Q7 | `color` is a theme token or `{light, dark}`. |
| Q8 | `meta.extraction.targets[].url`; evidence links are built for GitHub, GitLab and Bitbucket URL formats, plain text otherwise. |
| Q9 | elkjs is pinned to 0.9.3, the version that produced the reference layout. |
| Q10 | Inter (OFL, `@fontsource/inter` 5.x, Inter 4.0) Latin subset in weights 400, 500, 600 and 700 is embedded in every page; text is measured from metrics generated from the same files. |
| Q11 | The built page uses a strict CSP. If elkjs needs `eval`, work stops and is reported. |
| Q12 | `serve` rejects requests whose `Host` is not the bound host, whose `Origin` is not the app's own origin, and POSTs without a YAML or JSON content type. |
| Q13 | Playwright's own Chromium renders PNGs and runs the screenshot tests. |
| Q15 | In `serve`, graphs from files get an id from their path, posted graphs from the first 8 hex characters of the SHA-256 of their text. |
| Q16 | Dropped and pasted graphs are posted to the local server, which checks them. |
| Q17 | `#n=<id>` with a base id highlights every place the component appears; an exact copy id selects that copy. |
| Q18 | `assumed` edges are drawn at 45 % opacity with the dash `2 6`, replacing the kind's pattern. |
| Q19 | `SKILL.md` is verified by a separate sub-agent that gets only `SKILL.md` and the fixtures. |
| Q20 | The first target's real repositories are not available here; spec criteria 1 to 4 are reported as blocked until local clones are provided. |
| Q21 | No MCP server for now. |

## Readings of ambiguous parts of the docs

- **Copy per use when both ends are per-use.** The original page copies only the target end of its one edge from a bucket to an external sink that is itself copied per use. The generic rule: when both ends of an edge are copied per use, only the target end is copied. *Why:* closest to the page; a copy-to-copy edge would have no laid-out owner.
- **An edge touching a split node** moves to its channel's copy; the other end stays on its shared node, as in the page.
- **A shared node** is drawn for a base node only when at least one edge stays on it, or when it has no copies at all. *Why:* this is what the page does (96 shared nodes out of 106).
- **Groups for copies.** Copies, including split copies, take the group of the node at the other end of their first edge, in edge order, as in the page.
- **Several tags on one owner.** Every DLQ with exactly one inbound failure edge becomes a tag, stacked under its owner in edge order, even when the owner already has one (two rules on one bus, each with its own DLQ). The reference page has no owner with two DLQs, so its view graph is unchanged. *Why:* drawing the second one as a box made two DLQs of the same shape look different.
- **Dead-letter group.** A node whose type has `role: dead_letter` and exactly one inbound failure edge takes its owner's group, unless it sets `group` itself.
- **ELK options per group.** The page applies `separateConnectedComponents`, `aspectRatio 1.3` and `componentComponent 36` to every group except main. Here they are tied to `arrange: row` (`layout.elk_row`), which gives the same result for the reference graph.
- **Filters** run on the source graph first, then the transform reruns (design doc). The page filtered its precomputed view graph instead; copy numbering can therefore differ after a filter change, the structure does not.
- **Group filters** use the group a node gets from `nodes[].group` and `group_rules`.
- **Edges between two laid-out nodes in different groups** with `cross_group: link` are drawn as curves, like the page's DLQ links. The page did not draw them at all (the reference graph has none).
- **Extraction rules** (`check`, when `meta.extraction` or `meta.part` is present): evidence on every node and edge; confidence on every edge; `resource` when a node has template evidence; every `assumed` edge named in `meta.assumptions[].affects` (as `from>to` or edge id); evidence repos listed in `meta.extraction.targets`; `key` on nodes with a resource (error in partial files, warning otherwise); no 12-digit account ids in names.
- **Warnings beyond the design doc:** `unused-channel` (a channel on an edge without a split end) and `no-group` (no rule matches; the node goes to the first group).
- **Dark mode follows the system setting only.** The page has no theme switch, as in the original page; `render --dark` and Playwright's `colorScheme` select dark output.
- **`serve --allow-remote`** is accepted and warns that it has no effect: serve has no feature that fetches a remote URL, so the spec's rule holds without it.
- **`flowgraph check` prints JSON by default**, like the other extractor tools; `--text` prints `file:line:col: severity code: message`. Exit 1 on errors, 2 on usage errors.

## Schema additions

- `view` (edge label modes, quick filters, header stats) and `layout` (`elk`, `elk_row`) sections, for Q1, Q2 and the ELK spacing the design doc lists under "`layout:` defaults".
- `meta.description` (the header text), `groups[].short` (Q4), `types[]/kinds[].description` (Q6), `edges[].cross_group` (the design doc says the value "comes from the edge, then its source type, then its kind").
- Reserved, not rendered: `edges[].id`, `nodes[].subflow`.

## Extractor (M4)

- **Short-form intrinsics** (`!Ref`, `!GetAtt`, `!Sub` and the others) are read from the tag on each YAML node and turned into their long form while the template is walked. *Why:* this keeps the line of every value for evidence; resolving them through the `yaml` library's custom-tag hooks would lose positions. JSON templates go through the same reader.
- **Rendering values.** A parameter whose name matches the catalogue's environment pattern (`Env`, `Environment`, `Stage` …) renders as `<env>`, any other parameter as its default or `<Name>`, pseudo parameters as `<acct>`, `<region>`, `<stack>`. `!If` takes its first branch. `--env prod,dev` also replaces literal environment names. 12-digit account ids and email addresses are replaced in every output, including evidence quotes. *Why:* spec rule 6; `!If`'s first branch is the value when the condition holds, usually the production shape.
- **Node ids** are snake_case of the logical id. In `cdk.out` templates the 8-character hash CDK appends is dropped, so `ReplayStuckOrders9A1E7F2C` becomes `replay_stuck_orders`. *Why:* rule 5; the hash changes when the construct path does.
- **Keys** follow the catalogue (`aws:dynamodb:table:{name}`). A type outside the catalogue gets `aws:<service>:<type>:{name}`; a resource whose name CloudFormation generates gets `{stack}/{LogicalId}`. The stack name comes from `--stack`, `samconfig.toml`, the CDK template's file name, or the repository and template path.
- **Resources from other repositories** are written as nodes in the partial file that refers to them, with the same key and a `resource` holding only `provider`, `type` and `physical_name`. `merge` joins them into the node that has a logical id. *Why:* check requires `resource` on a node with template evidence; without a logical id the stack is unknown.
- **SAM implicit APIs** (`ServerlessRestApi`, `ServerlessHttpApi`) are listed by `resources` with `implicit: true`, so `coverage` asks for them like any other resource.
- **Link sources beyond the spec list:** EventBridge Scheduler schedules, on-success destinations (drawn with the destination's own kind), and S3 notifications to EventBridge (an edge to the default bus).
- **Extra edge kinds in the catalogue:** `api_request`, `schedule` and `kinesis_stream`, besides the kinds the spec names. *Why:* the spec lists node types only; these three are the declared SAM event types that have a natural kind.
- **Nodes for endpoints a template does not define.** `links` and `code-refs` print a ready node (`external[].node`) for each: resources from other repositories and the default bus keep their provider key and get a `resource` with `provider`, AWS type and `physical_name`; outside systems get `type: external`, a `resource` naming the construct, and a key built from it: `external:schedule:<stack>/<LogicalId>` (for a SAM `Schedule` event the `<Function><Event>` rule SAM generates), `external:<protocol>-subscriber:<stack>`, `external:<eventtype>:<stack>/<Function>/<Event>`. Evidence is the line that names the endpoint (the bus name, the schedule expression, the subscription protocol, the environment variable). *Why:* the check rules (`resource` on a node with template evidence, `key` on a node with a resource) stay as the spec states them for every node, and the agent no longer has to invent keys; the alternative, exempting `type: external` from the rules, would leave those nodes unjoinable by `merge` and without a stable identity on a rerun.
- **`code-refs` inferred edges** have the same shape as `links` links: `from` and `to` describe the endpoints, `edge` is the edge to write and passes the schema.
- **Empty labels** are left out of the edges `links` prints.
- **Kinesis streams are in the catalogue** (`kinesis_stream` node type, role `queue`; `AWS::Kinesis::Stream`, SDK calls and SAM Kinesis policy templates map to it). *Why:* every run had to hand-write the same type; the spec makes the catalogue a data file to extend.
- **`scan` lists `env_names`**: common environment words (`dev`, `test`, `qa`, `uat`, `stage`, `prod` …) that a template value joins to a name with `-`, `_`, `/` or `.`. The agent passes them as `--env`. *Why:* without it an agent learns that a template spells `prod` literally only from later output, and reruns every tool.
- **`EnvironmentType` is an environment parameter** too (also `EnvType`, `StageType`): its value is an environment name, and leaving it as `<EnvironmentType>` kept keys from joining across repositories that name the parameter differently.
- **`--exports <resources.json>`** (resources, links, access) resolves `Fn::ImportValue` to the exporting repository's resource: `<stack>` in the export name matches any stack name; several matches are narrowed to the export whose repository name starts the import; still ambiguous stays unresolved. An import of a known resource renders as its physical name, so ARNs built from it resolve. *Why:* every template in a multi-repository system imports from the others; agents were resolving each import by hand.
- **Imported roles.** `resources` lists an exported IAM role's grants with the export; `access --exports` gives them to a function whose `Role` imports it, with evidence in the defining repository and imports in the grant resolved again on the importing side. An endpoint another repository exports keeps that repository's node id, and two exported resources with the same id get the second one's name as id. `links` de-duplicates edges by endpoint key, not id. *Why:* the first real target keeps most roles in separate stacks, which left every call in those repositories without an IAM signal.
- **More ignored types:** nested stacks (their templates are read on their own), event archives, authorizers, custom domains and DNS records, certificates, and Cognito pools, clients, resource servers and domains (authentication configuration). *Why:* none of them carries data; listing each as a hand-written gap made two runs explain them differently.
- **`access --code-map <from>=<to>`** maps a missing code path (uncommitted build output) to the source folder a build script copies into it. `access` prints `code_uri` when the code is not found. *Why:* no tool runs a build; the agent reads the build script and states the mapping.
- **`code-refs --sdk-wrapper <module>=<service>`** treats classes imported from an in-house wrapper library, and subclasses of them in the same file, as SDK clients when they are built with a resource name from `os.environ`. The operation is unknown (`*`): any granted action on that service and resource counts, and the label lists those actions without the stream-reading ones. Python only. *Why:* the first real target calls DynamoDB, S3 and SQS only through such libraries, so rule 3 could never be met; the agent names the library, the tool still demands all three signals.
- **Python import following** reads every import of a file; it used to stop at the first import that resolved, and now also follows `from package import module`.
- **`coverage` `next`**: `ok` and the exit code stay about unexplained resources; when `meta.extraction.coverage` is missing or differs, `next` says to copy `by_repo` into the parts and merge again.
- **`build` counts**: `nodes` and `edges` are the graph's own (as `merge` prints them); `drawn.boxes` and `drawn.copies` count what the page draws.
- **Boolean flags** (`--open`, `--dark`, `--text`, `--force`, `--allow-remote`) never take the next argument as a value, so `serve --open graphs/` keeps `graphs/` as a path.
- **Writes into a Kinesis stream** (`PutRecord`, `PutRecords`) get the `kinesis_stream` kind, as SQS sends get `sqs_message`, since a stream starts its consumers.
- **Commit ids** may be 7 to 64 hex characters, so repositories that use SHA-256 object ids can be pinned.
- **Schedules** get one external node per rule or event, not one per expression. *Why:* several functions on `rate(1 hour)` would otherwise share a hub node, which the journey view avoids.
- **DLQs of rule targets and schedules** hang off the bus or schedule (the delivery failed, not the target).
- **SNS subscribers** by email, SMS or HTTPS become one external node per protocol (`email subscriber`); the address is never copied.
- **`code-refs`** starts at the handler file and follows its local imports; when the handler file cannot be found it reads every source file in the code folder. Code is found through `CodeUri`, a `Code` path (as `aws cloudformation package` takes), or CDK's `aws:asset:path` metadata. An inferred edge needs the call's resource argument to come from an environment variable of that function, and a grant whose actions include the operation and whose resources name the same resource; a `*` resource does not count. Calls that miss a signal are listed under `unmatched` with what is missing.
- **`coverage`** counts `resources_seen` without ignored types, matches a resource to a node by logical id (with the same stack or evidence path) or by key, and treats a `meta.extraction.gaps` entry as an explanation: with `resource` for a resource, without it for an unsupported file. It exits 1 when anything is unexplained, like `check` with errors. A node maps a resource by logical id only when its `resource.type` is that resource's type, so an outside node that names a rule cannot map another resource. `by_repo` gives the counts per repository, which the agent copies into each partial file in a second pass; `merge` sums them. `scan` prints `root` relative to the working folder, so run `coverage` from the same folder.
- **A ref that does not exist.** The agent stops and asks which ref to read; when no one can answer, it reads HEAD, records the branch it read as `ref`, and asks in the report. It never checks out another ref. *Why:* rule 1 needs a commit, and picking a ref silently would hide the mismatch.
- **`merge`** keeps the first definition of a type, kind or group and lists the others as conflicts; renames a node whose id another part already uses for a different key (`orders_table_shop_fulfilment`); de-duplicates edges by `from>to>kind` and channel, joining evidence and keeping the strongest confidence; puts the catch-all group rule last; and rewrites `assumptions[].affects` to the merged ids.
- **`diff`** pairs nodes by id (or by key with `--by key`) and edges by `from>to`, kind and channel. Evidence counts as changed when its repo, path or line changes.

## Tooling

- **Node 24 type stripping** runs the TypeScript sources directly (`node packages/cli/src/main.ts`); `tsc` (TypeScript 7) only type-checks. The browser runtime is bundled with esbuild. *Why:* no build step between editing and running the CLI.
