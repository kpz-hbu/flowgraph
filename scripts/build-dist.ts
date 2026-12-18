// Builds the installable CLI: dist/flowgraph.js (one ES module, run by plain Node) and dist/runtime/ (the viewer
// bundles and its CSS). Node does not strip TypeScript types under node_modules, so a global install needs this.
// Run: node scripts/build-dist.ts   (also run by `npm run prepare`, which npm runs when installing from GitHub)
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { buildRuntime } from '../packages/cli/src/assets.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
rmSync(root + 'dist', { recursive: true, force: true });
mkdirSync(root + 'dist/runtime', { recursive: true });

// the viewer runtime, for clones (packages/runtime/dist) and for the installed package (dist/runtime)
await buildRuntime({ force: true });
await buildRuntime({ force: true, dist: root + 'dist/runtime' });
for (const f of ['diagram.css', 'page.css']) copyFileSync(root + 'packages/runtime/src/' + f, root + 'dist/runtime/' + f);

await esbuild.build({
  entryPoints: [root + 'packages/cli/src/bin.ts'],
  outfile: root + 'dist/flowgraph.js',
  bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: false, legalComments: 'none', logLevel: 'warning',
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __flowgraphRequire } from 'node:module'; const require = __flowgraphRequire(import.meta.url);" },
  // elkjs is read as a file (it is also inlined into built pages); playwright and esbuild are optional at run time
  external: ['elkjs', 'playwright', 'esbuild'],
  alias: {
    '@flowgraph/core': root + 'packages/core/src/index.ts',
    '@flowgraph/core/browser': root + 'packages/core/src/browser.ts',
    '@flowgraph/extract': root + 'packages/extract/src/index.ts',
  },
});
console.log('dist: ok');
