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
- **Dead-letter group.** A node whose type has `role: dead_letter` and exactly one inbound failure edge takes its owner's group, unless it sets `group` itself.
- **ELK options per group.** The page applies `separateConnectedComponents`, `aspectRatio 1.3` and `componentComponent 36` to every group except main. Here they are tied to `arrange: row` (`layout.elk_row`), which gives the same result for the reference graph.
- **Filters** run on the source graph first, then the transform reruns (design doc). The page filtered its precomputed view graph instead; copy numbering can therefore differ after a filter change, the structure does not.
- **Group filters** use the group a node gets from `nodes[].group` and `group_rules`.
- **Edges between two laid-out nodes in different groups** with `cross_group: link` are drawn as curves, like the page's DLQ links. The page did not draw them at all (the reference graph has none).
- **Extraction rules** (`check`, when `meta.extraction` or `meta.part` is present): evidence on every node and edge; confidence on every edge; `resource` when a node has template evidence; every `assumed` edge named in `meta.assumptions[].affects` (as `from>to` or edge id); evidence repos listed in `meta.extraction.targets`; `key` on nodes with a resource (error in partial files, warning otherwise); no 12-digit account ids in names.
- **Warnings beyond the design doc:** `unused-channel` (a channel on an edge without a split end) and `no-group` (no rule matches; the node goes to the first group).
- **`flowgraph check` prints JSON by default**, like the other extractor tools; `--text` prints `file:line:col: severity code: message`. Exit 1 on errors, 2 on usage errors.

## Schema additions

- `view` (edge label modes, quick filters, header stats) and `layout` (`elk`, `elk_row`) sections, for Q1, Q2 and the ELK spacing the design doc lists under "`layout:` defaults".
- `meta.description` (the header text), `groups[].short` (Q4), `types[]/kinds[].description` (Q6), `edges[].cross_group` (the design doc says the value "comes from the edge, then its source type, then its kind").
- Reserved, not rendered: `edges[].id`, `nodes[].subflow`.

## Tooling

- **Node 24 type stripping** runs the TypeScript sources directly (`node packages/cli/src/main.ts`); `tsc` (TypeScript 7) only type-checks. The browser runtime is bundled with esbuild. *Why:* no build step between editing and running the CLI.
