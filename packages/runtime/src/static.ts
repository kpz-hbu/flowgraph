// Entry of a page written by `flowgraph build`: the graph and its layout are embedded; ELK runs only after a filter change.
import type { Drawing, SourceGraph } from '@flowgraph/core/browser';
import { Viewer } from './viewer.ts';
import { elkLoader } from './elk.ts';

interface PageData { graph: SourceGraph; drawing: Drawing; cdn?: { url: string; integrity: string } }

const data = JSON.parse(document.getElementById('fg-data')!.textContent!) as PageData;
const viewer = new Viewer(document.getElementById('app')!, { elk: elkLoader(data.cdn) });
void viewer.load(data.graph, data.drawing).then(() => { document.documentElement.dataset.ready = '1'; });
addEventListener('resize', () => viewer.fit());
addEventListener('hashchange', () => viewer.fromHash());
addEventListener('keydown', ev => { if (ev.key === 'Escape' && viewer.sel && !(document.getElementById('leg') as HTMLDialogElement).open) viewer.select(null); });
