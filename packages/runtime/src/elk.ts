// Loads elkjs in the page: already present (inline or served), or from the CDN on the first filter change.
import type { ElkLike } from '@flowgraph/core/browser';

declare global { interface Window { ELK?: new () => ElkLike } }

let pending: Promise<ElkLike | null> | null = null;
export function elkLoader(cdn?: { url: string; integrity: string }): () => Promise<ElkLike | null> {
  return () => {
    if (window.ELK) return Promise.resolve(new window.ELK());
    if (!cdn) return Promise.resolve(null);
    pending ??= new Promise(resolve => {
      const sc = document.createElement('script');
      sc.src = cdn.url;
      sc.integrity = cdn.integrity;
      sc.crossOrigin = 'anonymous';
      sc.onload = () => resolve(window.ELK ? new window.ELK() : null);
      sc.onerror = () => { pending = null; resolve(null); };
      document.head.append(sc);
    });
    return pending;
  };
}
