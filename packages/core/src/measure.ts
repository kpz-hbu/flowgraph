// Step 3 · Measure: text widths from the bundled Inter metrics, the same in the CLI and the page.
import metrics from './metrics.json' with { type: 'json' };

export type FontRole = 'name' | 'type' | 'label' | 'pill';
/** The page's fonts: node name 600 12px, type line and edge labels 10.5px, chips and tags 500 11px. */
export const FONTS: Record<FontRole, { weight: '400' | '500' | '600'; size: number }> = {
  name: { weight: '600', size: 12 },
  type: { weight: '400', size: 10.5 },
  label: { weight: '400', size: 10.5 },
  pill: { weight: '500', size: 11 },
};

type W = { upm: number; adv: Record<string, number>; kern: Record<string, number> };
const weights = metrics.weights as unknown as Record<string, W>;

/** Width of text in px. Characters outside the subset count as 0.6 em, which is what the fallback font roughly gives. */
export function textWidth(text: string, role: FontRole): number {
  const f = FONTS[role];
  const m = weights[f.weight]!;
  let u = 0;
  let prev: string | null = null;
  for (const ch of text) {
    const k = ch.codePointAt(0)!.toString(36);
    const a = m.adv[k];
    u += a ?? m.upm * 0.6;
    if (prev !== null && a !== undefined) u += m.kern[prev + ',' + k] ?? 0;
    prev = a !== undefined ? k : null;
  }
  return (u / m.upm) * f.size;
}

/** Word wrap as in the reference page: break after spaces, hyphens, underscores and slashes. */
export function wrap(text: string, max: number, role: FontRole): string[] {
  const words = text.split(/(?<=[\s\-_/])/);
  const out: string[] = [];
  let cur = '';
  for (const p of words) {
    if (cur && textWidth(cur + p, role) > max) { out.push(cur.trim()); cur = p; } else cur += p;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export const MAX_NODE_TEXT = 200;
export const ICON_COLUMN = 36;
export const LABEL_HEIGHT = 15;
export const CHIP_HEIGHT = 22;
export const CHIP_STEP = 26;
export const CHIP_INDENT = 16;

export interface NodeSize { lines: string[]; width: number; height: number }

/** A drawn node box: icon column, type line and up to three lines of name. */
export function nodeSize(typeLabel: string, name: string): NodeSize {
  const lines = wrap(name, MAX_NODE_TEXT, 'name').slice(0, 3);
  const w = Math.max(textWidth(typeLabel, 'type'), ...lines.map(l => textWidth(l, 'name')));
  return { lines, width: Math.max(140, Math.ceil(w) + 22 + ICON_COLUMN), height: 24 + lines.length * 15 };
}

/** A dead-letter tag: up to three lines of name next to a small icon. */
export function tagSize(name: string): { lines: string[]; width: number; height: number } {
  const lines = wrap(name, MAX_NODE_TEXT - 6, 'pill').slice(0, 3);
  return { lines, width: Math.ceil(Math.max(...lines.map(l => textWidth(l, 'pill')))) + 38, height: 10 + lines.length * 13 };
}

export const chipWidth = (text: string) => Math.ceil(textWidth(text, 'pill')) + 36;
export const labelSize = (text: string) => ({ width: Math.ceil(textWidth(text, 'label')) + 4, height: LABEL_HEIGHT });
