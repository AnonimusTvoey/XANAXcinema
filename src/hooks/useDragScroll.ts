import { useEffect, useRef, useState } from "react";

/**
 * Horizontal drag-to-scroll (mouse held) + vertical-wheel-to-horizontal
 * scrolling for overflow-x rows. Returns a ref callback spread and a
 * `dragging` flag for cursor styling. Clicks after a real drag are
 * suppressed so card tap targets do not fire accidentally.
 */
export function useDragScroll<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const drag = useRef<{ startX: number; startScroll: number; dragged: boolean } | null>(
    null,
  );
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);

  // Vertical wheel over the row scrolls it sideways (native wheel only
  // does that with Shift held or on horizontal trackpads).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (el.scrollWidth <= el.clientWidth) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const handlers = {
    onPointerDown: (event: React.PointerEvent<T>) => {
      if (event.button !== 0) return;
      const el = ref.current;
      if (!el) return;
      drag.current = {
        startX: event.clientX,
        startScroll: el.scrollLeft,
        dragged: false,
      };
      setDragging(true);
    },
    onPointerMove: (event: React.PointerEvent<T>) => {
      const current = drag.current;
      const el = ref.current;
      if (!current || !el) return;
      const dx = event.clientX - current.startX;
      if (Math.abs(dx) > 6) current.dragged = true;
      el.scrollLeft = current.startScroll - dx;
    },
    onPointerUp: () => {
      if (drag.current?.dragged) suppressClick.current = true;
      drag.current = null;
      setDragging(false);
    },
    onPointerCancel: () => {
      drag.current = null;
      setDragging(false);
    },
    onClickCapture: (event: React.MouseEvent<T>) => {
      if (suppressClick.current) {
        event.preventDefault();
        event.stopPropagation();
        suppressClick.current = false;
      }
    },
  };

  return { ref, dragging, handlers };
}
