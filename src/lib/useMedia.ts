import { useEffect, useState } from 'react';
import { isMediaRef, resolveMediaInHtml, resolveMediaRef } from './mediaStore';

/** Resolve a media:// ref (or passthrough URL/data-URL) to a playable src. */
export function useResolvedMediaSrc(
  src: string | undefined,
  ownerId?: string,
): string | undefined {
  const [resolved, setResolved] = useState<string | undefined>(
    isMediaRef(src) ? undefined : src,
  );
  useEffect(() => {
    let alive = true;
    if (!isMediaRef(src)) {
      setResolved(src);
      return;
    }
    setResolved(undefined);
    resolveMediaRef(src, ownerId).then((url) => {
      if (alive) setResolved(url);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [src, ownerId]);
  return resolved;
}

/** Resolve every media:// ref inside card HTML to blob URLs. */
export function useResolvedMediaHtml(html: string, ownerId?: string): string {
  const [resolved, setResolved] = useState(html);
  useEffect(() => {
    let alive = true;
    if (!html.includes('media://')) {
      setResolved(html);
      return;
    }
    resolveMediaInHtml(html, ownerId).then((out) => {
      if (alive) setResolved(out);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [html, ownerId]);
  return resolved;
}
