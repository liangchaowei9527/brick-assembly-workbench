import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import type { createBrickScene } from './brickScene';
import { indexSteps, type Assembly } from './assembly';

export type ViewportActions = { reset(): void; focus(id: string): void };
type Scene = ReturnType<typeof createBrickScene>;

type Props = {
  model: Assembly;
  step: number;
  highlight: boolean;
  selected: string | null;
  onPick: (id: string | null) => void;
  selectedGroup?: ReadonlySet<string>;
  onMultiPick?: (ids: string[], toggle: boolean) => void;
};
type Drag = { id: number; left: number; top: number; x0: number; y0: number; x: number; y: number };

export const BrickViewport = forwardRef<ViewportActions, Props>(function BrickViewport(
  { model, step, highlight, selected, onPick, selectedGroup, onMultiPick }, ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const { parts, source, steps, meshes } = model;
  const geometryKey = useMemo(() => JSON.stringify([source, parts.map(({ id, type, color, x, y, z, rotation, height, matrix, size, mesh }) =>
    [id, type, color, x, y, z, rotation, height, matrix, size, mesh])]), [parts, source]);
  const identity = useMemo(() => ({ geometryKey, meshes }), [geometryKey, meshes]);
  const geometryRef = useRef({ parts, source, meshes });
  const onPickRef = useRef(onPick);
  const stepById = useMemo(() => indexSteps({ steps }), [steps]);
  const [view, setView] = useState<{ identity: typeof identity; scene: Scene | null } | null>(null);
  const ready = view?.identity === identity;
  const scene = ready ? view.scene : null;
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  useImperativeHandle(ref, () => ({ reset: () => scene?.resetView(), focus: id => scene?.focus(id) }), [scene]);

  useLayoutEffect(() => { geometryRef.current = { parts, source, meshes }; }, [parts, source, meshes]);
  useLayoutEffect(() => { onPickRef.current = onPick; }, [onPick]);

  useEffect(() => {
    let canceled = false;
    let active: Scene | undefined;
    const geometry = geometryRef.current;
    import('./brickScene').then(({ createBrickScene }) => {
      if (canceled || !host.current) return;
      active = createBrickScene(host.current, geometry, id => onPickRef.current(id));
      setView({ identity, scene: active });
    }).catch(() => { if (!canceled) setView({ identity, scene: null }); });
    return () => {
      canceled = true;
      active?.dispose();
    };
  }, [identity]);

  useEffect(() => {
    scene?.assignSteps(stepById);
  }, [scene, stepById]);

  useEffect(() => {
    if (!scene) return;
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    scene.update(step, highlight, highlight && !preference.matches);
    const stopMotion = () => {
      if (preference.matches) scene.update(step, highlight, false);
    };
    preference.addEventListener('change', stopMotion);
    return () => preference.removeEventListener('change', stopMotion);
  }, [scene, stepById, step, highlight]);

  useEffect(() => {
    scene?.select(selected, selectedGroup);
  }, [scene, selected, selectedGroup]);

  return (
    <div className="viewport">
      <div ref={host} className="canvas-host"
        onPointerDownCapture={event => {
          if (!scene || !onMultiPick || !event.shiftKey || !event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          const { left, top } = event.currentTarget.getBoundingClientRect();
          const { clientX: x, clientY: y, pointerId: id } = event;
          dragRef.current = { id, left, top, x0: x, y0: y, x, y };
          setDrag(dragRef.current);
        }}
        onPointerMoveCapture={event => {
          const active = dragRef.current;
          if (active?.id !== event.pointerId) return;
          setDrag({ ...active, x: event.clientX, y: event.clientY });
        }}
        onPointerUpCapture={event => {
          const active = dragRef.current;
          if (active?.id !== event.pointerId) return;
          event.stopPropagation();
          dragRef.current = null;
          setDrag(null);
          if (Math.hypot(event.clientX - active.x0, event.clientY - active.y0) <= 5) {
            const id = scene?.pickAt(event.clientX, event.clientY);
            if (id) onMultiPick?.([id], true);
          } else if (scene) onMultiPick?.(scene.boxPick(active.x0, active.y0, event.clientX, event.clientY), false);
        }}
        onLostPointerCapture={() => {
          dragRef.current = null;
          setDrag(null);
        }} />
      {drag && <div aria-hidden="true" className="viewport-selection-box" style={{
        left: Math.min(drag.x, drag.x0) - drag.left, top: Math.min(drag.y, drag.y0) - drag.top,
        width: Math.abs(drag.x - drag.x0), height: Math.abs(drag.y - drag.y0),
      }} />}
      {scene ? (
        <>
          <div className="viewport-tools" aria-label="缩放控制">
            <button type="button" aria-label="放大模型" title="放大模型" onClick={() => scene.zoom(1.2)}><ZoomIn size={18} /></button>
            <button type="button" aria-label="缩小模型" title="缩小模型" onClick={() => scene.zoom(1 / 1.2)}><ZoomOut size={18} /></button>
          </div>
          <span className="viewport-hint">拖动旋转 · 滚轮或双指缩放</span>
        </>
      ) : <div className="viewport-error" role="status">
        {ready ? '无法打开 3D 视图。仍可查看搭建步骤和零件清单。' : '正在加载 3D 视图…'}
      </div>}
    </div>
  );
});
