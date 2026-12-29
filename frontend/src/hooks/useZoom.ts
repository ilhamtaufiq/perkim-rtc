import { useCallback, useEffect, useRef, useState } from "react";

const MAX_ZOOM = 8;
interface View {
  zoom: number;
  x: number;
  y: number;
}
const HOME: View = { zoom: 1, x: 0, y: 0 };

/** Zoom digital: roda mouse, cubit, dan geser. x/y adalah pergeseran dari tengah dalam px. */
export function useZoom() {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<View>(HOME);

  /** Ubah zoom dengan titik (px, py; relatif tengah) tetap di tempatnya. */
  const zoomAt = useCallback((factor: number, px: number, py: number) => {
    setView((v) => {
      const zoom = Math.min(MAX_ZOOM, Math.max(1, v.zoom * factor));
      const ratio = zoom / v.zoom;
      return clamp({ zoom, x: px - (px - v.x) * ratio, y: py - (py - v.y) * ratio }, stageRef.current);
    });
  }, []);

  const zoomBy = useCallback((factor: number) => zoomAt(factor, 0, 0), [zoomAt]);
  const reset = useCallback(() => setView(HOME), []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const pointers = new Map<number, { x: number; y: number }>();
    const fromCenter = (x: number, y: number) => {
      const box = stage.getBoundingClientRect();
      return [x - box.left - box.width / 2, y - box.top - box.height / 2] as const;
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomAt(Math.exp(-event.deltaY * 0.002), ...fromCenter(event.clientX, event.clientY));
    };
    const onDown = (event: PointerEvent) => {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      stage.setPointerCapture(event.pointerId);
    };
    const onMove = (event: PointerEvent) => {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const current = { x: event.clientX, y: event.clientY };
      const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
      pointers.set(event.pointerId, current);
      if (other) {
        const before = Math.hypot(previous.x - other.x, previous.y - other.y);
        const after = Math.hypot(current.x - other.x, current.y - other.y);
        const middle = fromCenter((current.x + other.x) / 2, (current.y + other.y) / 2);
        if (before > 0) zoomAt(after / before, ...middle);
      } else {
        setView((v) =>
          clamp({ ...v, x: v.x + current.x - previous.x, y: v.y + current.y - previous.y }, stage),
        );
      }
    };
    const onUp = (event: PointerEvent) => void pointers.delete(event.pointerId);
    const onDouble = (event: MouseEvent) => {
      const point = fromCenter(event.clientX, event.clientY);
      setView((v) =>
        v.zoom > 1 ? HOME : clamp({ zoom: 2.5, x: -point[0] * 1.5, y: -point[1] * 1.5 }, stage),
      );
    };
    const onResize = new ResizeObserver(() => setView((v) => clamp(v, stage)));
    onResize.observe(stage);
    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("pointerdown", onDown);
    stage.addEventListener("pointermove", onMove);
    stage.addEventListener("pointerup", onUp);
    stage.addEventListener("pointercancel", onUp);
    stage.addEventListener("dblclick", onDouble);
    return () => {
      onResize.disconnect();
      stage.removeEventListener("wheel", onWheel);
      stage.removeEventListener("pointerdown", onDown);
      stage.removeEventListener("pointermove", onMove);
      stage.removeEventListener("pointerup", onUp);
      stage.removeEventListener("pointercancel", onUp);
      stage.removeEventListener("dblclick", onDouble);
    };
  }, [zoomAt]);

  return {
    stageRef,
    zoom: view.zoom,
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`,
    zoomBy,
    reset,
  };
}

/** Jaga agar gambar tidak bisa digeser keluar panggung. */
function clamp(view: View, stage: HTMLElement | null): View {
  const limitX = ((stage?.clientWidth ?? 0) * (view.zoom - 1)) / 2;
  const limitY = ((stage?.clientHeight ?? 0) * (view.zoom - 1)) / 2;
  return {
    zoom: view.zoom,
    x: Math.min(limitX, Math.max(-limitX, view.x)),
    y: Math.min(limitY, Math.max(-limitY, view.y)),
  };
}
