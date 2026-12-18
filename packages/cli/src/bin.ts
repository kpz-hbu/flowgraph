// Entry of the installed CLI (dist/flowgraph.js).
import { main } from './main.ts';
main(process.argv.slice(2)).then(code => { process.exitCode = code; });
