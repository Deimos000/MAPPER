/**
 * Measure a DOM element and keep the measurement in state.
 *
 * The projection is fitted to the viewport in pixels, so the renderer has to
 * know the container's real size before it can draw anything — and it has to
 * learn about a resize, because a stale projection means the ink the player
 * draws is unprojected against a camera that is no longer on screen.
 *
 * `ResizeObserver` rather than a window `resize` listener: the map lives inside
 * a flex/grid shell whose size changes when a side panel opens, which the window
 * never hears about. The window listener is kept only as a fallback for
 * environments without the observer (jsdom, very old Safari).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export interface Size {
  width: number;
  height: number;
}

const ZERO: Size = { width: 0, height: 0 };

function measure(element: Element): Size {
  const rect = element.getBoundingClientRect();
  // Round rather than floor: a fractional CSS size otherwise oscillates the
  // projection by a pixel on every observation and re-memoises the whole map.
  return { width: Math.round(rect.width), height: Math.round(rect.height) };
}

/**
 * Returns a ref callback to attach to the element, plus its current size.
 * Size is `{0, 0}` until the first measurement lands.
 */
export function useElementSize<T extends Element>(): [(node: T | null) => void, Size] {
  const [size, setSize] = useState<Size>(ZERO);
  const nodeRef = useRef<T | null>(null);

  const apply = useCallback((next: Size) => {
    // Guarding here rather than relying on React's bail-out: the object is new
    // on every observation, so without this every scroll-induced sub-pixel
    // reflow would re-render the map.
    setSize((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
  }, []);

  const ref = useCallback(
    (node: T | null) => {
      nodeRef.current = node;
      if (node !== null) apply(measure(node));
    },
    [apply],
  );

  useEffect(() => {
    const node = nodeRef.current;
    if (node === null) return;
    apply(measure(node));

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(() => {
        const current = nodeRef.current;
        if (current !== null) apply(measure(current));
      });
      observer.observe(node);
      return () => {
        observer.disconnect();
      };
    }

    if (typeof window === 'undefined') return;
    const onResize = (): void => {
      const current = nodeRef.current;
      if (current !== null) apply(measure(current));
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, [apply]);

  return [ref, size];
}
