// Small DOM helpers. Graph text is only ever set through textContent or attribute values.
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean | undefined> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
}

const SVGNS = 'http://www.w3.org/2000/svg';
export function s(tag: string, attrs: Record<string, string> = {}, ...kids: Node[]): SVGElement {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

/** Parses SVG markup built by @flowgraph/core (every text value escaped) with the XML parser, which never runs scripts. */
export function svgFragment(markup: string): DocumentFragment {
  const doc = new DOMParser().parseFromString(`<svg xmlns="${SVGNS}">${markup}</svg>`, 'image/svg+xml');
  const frag = document.createDocumentFragment();
  const root = doc.documentElement;
  if (root.nodeName !== 'svg' || doc.getElementsByTagName('parsererror').length) return frag;
  for (const c of [...root.childNodes]) frag.append(document.importNode(c, true));
  // defence in depth: nothing active survives
  frag.querySelectorAll('script,foreignObject').forEach(n => n.remove());
  return frag;
}

export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
export const clear = (el: Element) => { while (el.firstChild) el.firstChild.remove(); };
