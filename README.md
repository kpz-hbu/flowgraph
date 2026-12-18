# flowgraph

> **Note:** an AI agent wrote all of this repository: code, tests, fixtures and docs. A person set the requirements and reviewed the results, but did not write it. Read and test it before you rely on it.

Turn a data flow graph file into an interactive, readable diagram, and let an agent extract that file from CloudFormation and SAM templates.

- **`flowgraph/v1`**: a YAML or JSON file with components (nodes), connections (edges) and per-type drawing rules. [`schema/flowgraph.schema.json`](schema/flowgraph.schema.json) describes it; [`examples/shop-orders.yaml`](examples/shop-orders.yaml) uses every rule.
- **Renderer**: `flowgraph serve` runs a local app that renders every graph it is given and redraws on save; `flowgraph build` writes one standalone HTML page that works offline; `flowgraph render` writes an SVG or PNG.
- **Extractor**: 11 CLI tools and an agent skill. The agent reads templates and handler code through the tools and writes a graph that passes `flowgraph check` and `flowgraph coverage`.

## Install

Node.js 24 or later.

```sh
npm install -g github:kpz-hbu/flowgraph
flowgraph --version
```

npm clones the repository, builds the CLI into `dist/` and links `flowgraph` onto your `PATH`. Recent npm versions refuse git installs unless you allow them; if npm stops with `EALLOWGIT`, run:

```sh
npm install -g --allow-git=all github:kpz-hbu/flowgraph
```

It may then warn that the `prepare` script of the global copy was blocked. That is harmless: npm has already built `dist/` while packing the clone.

From a clone instead:

```sh
git clone https://github.com/kpz-hbu/flowgraph && cd flowgraph
npm install          # also builds dist/
npm link             # optional: puts flowgraph on your PATH
```

PNG output and the test suite use Playwright's Chromium, installed once with `npx playwright install chromium`. Everything else needs no browser.

### The agent skill (kiro-cli)

```sh
flowgraph skill install
```

This copies [`skill/`](skill/) into `~/.kiro/skills/flowgraph/`, where kiro-cli loads skills. It never overwrites a file you changed there; `--force` replaces it. For another agent, include [`skill/AGENTS.md`](skill/AGENTS.md) in its `AGENTS.md`: it is the same text as a section.

Then ask the agent, for example: *"Use the flowgraph skill to map the data flow in ~/src/checkout and ~/src/fulfilment at main."* It starts `flowgraph serve parts/ graph.yaml`, gives you the address, and saves each step, so you watch the graph being built in your browser.

## Use

```sh
flowgraph check graph.yaml --text                  # errors and warnings with file:line:column
flowgraph serve graphs/ --open                     # local app on 127.0.0.1:4173; redraws on save
flowgraph build graph.yaml -o graph.html           # one offline page (--elk cdn for a smaller file)
flowgraph render graph.yaml --svg graph.svg        # or --png graph.png [--dark] [--scale 2]
```

`serve` also accepts graphs dropped on the page, pasted into it, or posted to `POST /api/graphs` (YAML or JSON), and links each one as `/g/<id>`. It binds to 127.0.0.1 and rejects other hosts and origins.

### Extractor tools

Each prints JSON, reads local paths only, never runs target code or calls AWS, and exits non-zero on error.

| Command | Reads | Prints |
| --- | --- | --- |
| `schema` | | JSON Schema, AWS catalogue, authoring guide |
| `scan <repo>` | a repository | infrastructure files by format; unsupported ones with a reason |
| `resources <template>` | a template | resources with physical name, key and the node to write |
| `links <template>` | a template | declared edges with evidence |
| `access <template>` | a template | per function: IAM grants and environment variables |
| `code-refs <repo> --access <access.json>` | handler code | SDK calls; inferred edges where IAM, variable and call agree |
| `sfn <template> --id <Id>` | a state machine | states and the resource each task calls |
| `merge <part…> -o graph.yaml` | partial graphs | one graph, joined by key; conflicts |
| `check <graph>` | a graph | schema, semantic and extraction-rule errors |
| `coverage <graph> <scan.json…>` | a graph and scans | template resources missing from the graph, with reasons |
| `diff <a> <b>` | two graphs | nodes and edges added, removed or changed |

[`skill/SKILL.md`](skill/SKILL.md) is the workflow that ties them together. [`fixtures/cfn/`](fixtures/cfn/) holds made-up repositories to try it on.

## Develop

```sh
npm test             # vitest: checker, extractor, renderer, browser tests
npm run typecheck
npm run build        # dist/ (the installed CLI) and packages/runtime/dist/
node packages/cli/src/main.ts <command>   # run from source; Node strips the types
```

`DECISIONS.md` records every design decision and how the docs were read where they were ambiguous.

The bundled Inter font is under the SIL Open Font License ([`assets/fonts/LICENSE.txt`](assets/fonts/LICENSE.txt)); the AWS icons come from `aws-icons` (MIT, [`icons/aws/LICENSE`](icons/aws/LICENSE)).
