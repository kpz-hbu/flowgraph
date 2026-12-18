// Step 5 · Route: one SVG path per edge, from ELK sections (rounded orthogonal), chip and tag stubs, and float curves.
// Ported from the reference page's pathD and routeJ.
import type { ElkSection, Layout } from './layout.ts';
import type { Route, ViewGraph } from './transform.ts';

export interface Routed {
  /** Source edge index. */
  i: number;
  route: Route;
  d: string;
  /** A laid-out edge whose path is longer than LONG_EDGE is drawn faint until highlighted. */
  long: boolean;
  label?: { text: string; x: number; y: number; width: number; height: number };
}

export const LONG_EDGE = 1600;
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Rounded orthogonal path through an ELK section. */
export function pathD(s: ElkSection): string {
  const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
  let d = `M${r2(pts[0]!.x)},${r2(pts[0]!.y)}`;
  const r = 6;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1]!, b = pts[i]!, c = pts[i + 1]!;
    const d1 = Math.hypot(b.x - a.x, b.y - a.y), d2 = Math.hypot(c.x - b.x, c.y - b.y);
    if (!d1 || !d2) { d += `L${r2(b.x)},${r2(b.y)}`; continue; }
    const rr = Math.min(r, d1 / 2, d2 / 2);
    const p1 = { x: b.x - (b.x - a.x) / d1 * rr, y: b.y - (b.y - a.y) / d1 * rr };
    const p2 = { x: b.x + (c.x - b.x) / d2 * rr, y: b.y + (c.y - b.y) / d2 * rr };
    d += `L${r2(p1.x)},${r2(p1.y)}Q${r2(b.x)},${r2(b.y)} ${r2(p2.x)},${r2(p2.y)}`;
  }
  const l = pts[pts.length - 1]!;
  return d + `L${r2(l.x)},${r2(l.y)}`;
}

export function route(view: ViewGraph, L: Layout): Routed[] {
  const out: Routed[] = [];
  const pos = L.boxes;
  for (const le of L.edges) {
    let len = 0;
    for (const s of le.sections) {
      const p = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
      for (let i = 1; i < p.length; i++) len += Math.abs(p[i]!.x - p[i - 1]!.x) + Math.abs(p[i]!.y - p[i - 1]!.y);
    }
    out.push({ i: le.i, route: 'layout', d: le.sections.map(pathD).join(''), long: len > LONG_EDGE, ...(le.label ? { label: le.label } : {}) });
  }
  for (const e of view.edges) {
    if (e.route === 'layout') continue;
    const a = pos[e.from], b = pos[e.to];
    if (!a || !b) continue;
    if (e.route === 'stub') {
      out.push({ i: e.i, route: 'stub', long: false, d: `M${r2(a.x + 16)},${r2(a.y + a.bh)}L${r2(a.x + 16)},${r2(b.y)}` });
    } else if (e.route === 'chip') {
      const [o, c] = a.drawn === 'chip' ? [b, a] : [a, b];
      const x0 = r2(o.x + 8), y0 = r2(o.y + o.bh), ym = r2(c.y + 11);
      out.push({ i: e.i, route: 'chip', long: false, d: a.drawn === 'chip' ? `M${r2(c.x)},${ym}L${x0},${ym}L${x0},${y0}` : `M${x0},${y0}L${x0},${ym}L${r2(c.x)},${ym}` });
    } else {
      const x1 = a.x + a.width, y1 = a.y + a.height / 2, x2 = b.x, y2 = b.y + b.height / 2, dx = Math.max(80, Math.abs(x2 - x1) / 2);
      out.push({ i: e.i, route: 'float', long: false, d: `M${r2(x1)},${r2(y1)}C${r2(x1 + dx)},${r2(y1)} ${r2(x2 - dx)},${r2(y2)} ${r2(x2)},${r2(y2)}` });
    }
  }
  return out;
}
