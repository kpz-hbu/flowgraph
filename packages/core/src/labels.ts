// Edge labels from view.edge_labels modes (mockup Q1).
import type { EdgeDef, LabelMode, SourceGraph } from './types.ts';

const BUILTIN: LabelMode[] = [
  { id: 'all', title: 'All', parts: [{ field: 'label' }] },
  { id: 'none', title: 'None', parts: [] },
];

export const labelModes = (g: SourceGraph): LabelMode[] => g.view?.edge_labels?.modes ?? BUILTIN;
export const defaultLabelMode = (g: SourceGraph): string => g.view?.edge_labels?.default ?? labelModes(g)[0]!.id;

/** The first part that gives text is the label. */
export function edgeLabel(g: SourceGraph, e: EdgeDef, modeId: string): string {
  const mode = labelModes(g).find(m => m.id === modeId);
  if (!mode) return '';
  for (const p of mode.parts) {
    if (p.kinds && !p.kinds.includes(e.kind)) continue;
    let text = '';
    if (p.field === 'label') text = e.label ?? '';
    else if (p.attr) {
      const v = e.attrs?.[p.attr];
      text = Array.isArray(v) ? v.join(p.join ?? ', ') : (v ?? '');
    }
    if (text) return (p.prefix ?? '') + text + (p.suffix ?? '');
  }
  return '';
}
