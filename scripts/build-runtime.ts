// Bundles the viewer runtime for the page (static.js) and the serve app (app.js) into packages/runtime/dist/.
// Run: node scripts/build-runtime.ts   (also run by `npm run prepare`)
import { buildRuntime } from '../packages/cli/src/assets.ts';
await buildRuntime({ force: true });
console.log('packages/runtime/dist: ok');
