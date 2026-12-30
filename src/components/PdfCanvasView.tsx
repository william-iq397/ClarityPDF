import React, { useEffect, useRef, useState } from 'react';
import type { BoundingBoxNorm, BrushStroke, PageState, TextBlock } from '../types/pdf';
import { renderBrushStrokesToCanvas, renderEditedBlockPatch } from '../lib/imageForensics';
import { isBlockModified } from '../lib/pdfEngine';

export type InteractionTool = 'select' | 'draw-ocr' | 'eyedropper' | 'brush';

type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

interface ActiveTransform {
  kind: 'move' | 'resize' | 'rotate';
  blockId: string;
  handle?: ResizeHandle;
  startClientX: number;
  startClientY: number;
  startBox: BoundingBoxNorm;
  startRotationDeg: number;
  centerClientX: number;
  centerClientY: number;
  startPointerAngleDeg: number;
  overlayW: number;
  overlayH: number;
  didChange: boolean;
}

interface PdfCanvasViewProps {
  pageState: PageState;
  baseCanvas: HTMLCanvasElement | null;
  zoom: number;
  selectedBlockId: string | null;
  tool: InteractionTool;
  compareOriginal: boolean;
  isAnalyzingRegion: boolean;
  showCutMarginOutline?: boolean;
  brushColor: string;
  brushThickness: number;
  brushLayer: 'below' | 'above';
  onAddBrushStroke: (stroke: BrushStroke) => void;
  onSelectBlock: (id: string | null) => void;
  onUpdateBlock: (id: string, updater: (b: TextBlock) => TextBlock, recordHistory?: boolean) => void;
  onTransformStart?: () => void;
  onTransformEnd?: (didChange: boolean) => void;
  onDrawRegionComplete: (box: BoundingBoxNorm) => void;
  onSampleColor: (hex: string) => void;
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeDeltaDeg(delta: number): number {
  let d = delta % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

const HANDLE_DEFS: Array<{
  id: ResizeHandle;
  posClass: string;
  shapeClass: string;
  cursor: string;
}> = [
  { id: 'nw', posClass: '-top-2 -left-2 sm:-top-1.5 sm:-left-1.5', shapeClass: 'w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 rounded-[2px]', cursor: 'nwse-resize' },
  { id: 'n', posClass: '-top-1.5 left-1/2 -translate-x-1/2', shapeClass: 'w-5 h-2 sm:w-4 sm:h-1.5 rounded-full', cursor: 'ns-resize' },
  { id: 'ne', posClass: '-top-2 -right-2 sm:-top-1.5 sm:-right-1.5', shapeClass: 'w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 rounded-[2px]', cursor: 'nesw-resize' },
  { id: 'e', posClass: 'top-1/2 -right-1.5 -translate-y-1/2', shapeClass: 'w-2 h-5 sm:w-1.5 sm:h-4 rounded-full', cursor: 'ew-resize' },
  { id: 'se', posClass: '-bottom-2 -right-2 sm:-bottom-1.5 sm:-right-1.5', shapeClass: 'w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 rounded-[2px]', cursor: 'nwse-resize' },
  { id: 's', posClass: '-bottom-1.5 left-1/2 -translate-x-1/2', shapeClass: 'w-5 h-2 sm:w-4 sm:h-1.5 rounded-full', cursor: 'ns-resize' },
  { id: 'sw', posClass: '-bottom-2 -left-2 sm:-bottom-1.5 sm:-left-1.5', shapeClass: 'w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 rounded-[2px]', cursor: 'nesw-resize' },
  { id: 'w', posClass: 'top-1/2 -left-1.5 -translate-y-1/2', shapeClass: 'w-2 h-5 sm:w-1.5 sm:h-4 rounded-full', cursor: 'ew-resize' },
];

export const PdfCanvasView: React.FC<PdfCanvasViewProps> = ({
  pageState,
  baseCanvas,
  zoom,
  selectedBlockId,
  tool,
  compareOriginal,
  isAnalyzingRegion,
  showCutMarginOutline = false,
  brushColor,
  brushThickness,
  brushLayer,
  onAddBrushStroke,
  onSelectBlock,
  onUpdateBlock,
  onTransformStart,
  onTransformEnd,
  onDrawRegionComplete,
  onSampleColor,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const activeTransformRef = useRef<ActiveTransform | null>(null);
  const onUpdateBlockRef = useRef(onUpdateBlock);
  const onTransformEndRef = useRef(onTransformEnd);
  const brushPointsRef = useRef<Array<{ x: number; y: number }>>([]);

  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [activeAngleReadout, setActiveAngleReadout] = useState<number | null>(null);
  const [liveBrushPoints, setLiveBrushPoints] = useState<Array<{ x: number; y: number }> | null>(null);
  const [brushCursor, setBrushCursor] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    onUpdateBlockRef.current = onUpdateBlock;
  }, [onUpdateBlock]);

  useEffect(() => {
    onTransformEndRef.current = onTransformEnd;
  }, [onTransformEnd]);

  // Paint the live composited PDF canvas:
  // Original rendered page pixels + ONLY the edited blocks' seamless matched patches
  useEffect(() => {
    const out = displayCanvasRef.current;
    if (!out || !baseCanvas) return;

    if (out.width !== baseCanvas.width || out.height !== baseCanvas.height) {
      out.width = baseCanvas.width;
      out.height = baseCanvas.height;
    }

    const ctx = out.getContext('2d', { alpha: false });
    if (!ctx) return;

    ctx.drawImage(baseCanvas, 0, 0);

    if (compareOriginal) return;

    // 1. Background brush strokes drawn underneath edited text
    renderBrushStrokesToCanvas(ctx, pageState.brushStrokes, out.width, out.height, pageState.widthPt, 'below');

    // 2. Edited text patches
    for (const block of pageState.blocks) {
      if (!isBlockModified(block)) continue;
      const patch = renderEditedBlockPatch(baseCanvas, block, pageState.heightPt, 1.5);
      ctx.drawImage(
        patch.canvas,
        patch.normX * out.width,
        patch.normY * out.height,
        patch.normW * out.width,
        patch.normH * out.height,
      );
    }

    // 3. Background brush strokes drawn above edited text
    renderBrushStrokesToCanvas(ctx, pageState.brushStrokes, out.width, out.height, pageState.widthPt, 'above');
  }, [baseCanvas, pageState.blocks, pageState.brushStrokes, pageState.heightPt, pageState.widthPt, compareOriginal]);

  // Global window pointer listeners for smooth direct drag/resize/rotate tracking
  useEffect(() => {
    const handleWindowMove = (e: PointerEvent) => {
      const tr = activeTransformRef.current;
      if (!tr) return;

      const dx = e.clientX - tr.startClientX;
      const dy = e.clientY - tr.startClientY;

      if (tr.kind === 'move') {
        if (!tr.didChange && Math.hypot(dx, dy) < 3) return;
        tr.didChange = true;
        const nx = clamp(tr.startBox.x + dx / tr.overlayW, 0, 1 - tr.startBox.w);
        const ny = clamp(tr.startBox.y + dy / tr.overlayH, 0, 1 - tr.startBox.h);
        onUpdateBlockRef.current(
          tr.blockId,
          (b) => ({
            ...b,
            box: { ...b.box, x: nx, y: ny },
          }),
          false,
        );
        return;
      }

      if (tr.kind === 'rotate') {
        // Require intentional drag before flipping userRotated so a simple click never mutates the block
        if (!tr.didChange && Math.hypot(dx, dy) < 3) return;
        const currAngle = Math.atan2(e.clientY - tr.centerClientY, e.clientX - tr.centerClientX) * (180 / Math.PI);
        const delta = normalizeDeltaDeg(currAngle - tr.startPointerAngleDeg);
        let nextDeg = clamp(tr.startRotationDeg + delta, -45, 45);
        // Gentle magnetic snap to level (0°)
        if (Math.abs(nextDeg) < 1.2) nextDeg = 0;
        nextDeg = Number(nextDeg.toFixed(1));
        tr.didChange = true;
        setActiveAngleReadout(nextDeg);
        onUpdateBlockRef.current(
          tr.blockId,
          (b) => ({
            ...b,
            userRotated: true,
            style: { ...b.style, rotationDeg: nextDeg },
          }),
          false,
        );
        return;
      }

      if (tr.kind === 'resize' && tr.handle) {
        if (!tr.didChange && Math.hypot(dx, dy) < 2) return;
        const h = tr.handle;
        const OW = tr.overlayW;
        const OH = tr.overlayH;
        const bw = tr.startBox.w * OW;
        const bh = tr.startBox.h * OH;
        const cx = tr.startBox.x * OW + bw / 2;
        const cy = tr.startBox.y * OH + bh / 2;

        const rad = (tr.startRotationDeg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);

        // Project drag delta into box's rotated local frame so opposite edge stays pinned
        const ldx = dx * cos + dy * sin;
        const ldy = -dx * sin + dy * cos;

        const minW = 10;
        const minH = 8;

        let dw = 0;
        let dh = 0;
        let shiftLocalX = 0;
        let shiftLocalY = 0;

        if (h.includes('e')) {
          dw = Math.max(minW - bw, ldx);
          shiftLocalX = dw / 2;
        } else if (h.includes('w')) {
          dw = Math.max(minW - bw, -ldx);
          shiftLocalX = -dw / 2;
        }

        if (h.includes('s')) {
          dh = Math.max(minH - bh, ldy);
          shiftLocalY = dh / 2;
        } else if (h.includes('n')) {
          dh = Math.max(minH - bh, -ldy);
          shiftLocalY = -dh / 2;
        }

        const newWpx = bw + dw;
        const newHpx = bh + dh;
        const newCx = cx + shiftLocalX * cos - shiftLocalY * sin;
        const newCy = cy + shiftLocalX * sin + shiftLocalY * cos;

        const newW = clamp(newWpx / OW, minW / OW, 1);
        const newH = clamp(newHpx / OH, minH / OH, 1);
        const newX = clamp((newCx - (newW * OW) / 2) / OW, 0, 1 - newW);
        const newY = clamp((newCy - (newH * OH) / 2) / OH, 0, 1 - newH);

        tr.didChange = true;
        onUpdateBlockRef.current(
          tr.blockId,
          (b) => ({
            ...b,
            box: { x: newX, y: newY, w: newW, h: newH },
          }),
          false,
        );
      }
    };

    const handleWindowUp = () => {
      const tr = activeTransformRef.current;
      if (!tr) return;
      activeTransformRef.current = null;
      setActiveAngleReadout(null);
      onTransformEndRef.current?.(tr.didChange);
    };

    window.addEventListener('pointermove', handleWindowMove);
    window.addEventListener('pointerup', handleWindowUp);
    window.addEventListener('pointercancel', handleWindowUp);
    return () => {
      window.removeEventListener('pointermove', handleWindowMove);
      window.removeEventListener('pointerup', handleWindowUp);
      window.removeEventListener('pointercancel', handleWindowUp);
    };
  }, []);

  const beginTransform = (
    e: React.PointerEvent,
    block: TextBlock,
    kind: ActiveTransform['kind'],
    handle?: ResizeHandle,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();

    const ov = overlayRef.current;
    if (!ov) return;
    const rect = ov.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const centerClientX = rect.left + (block.box.x + block.box.w / 2) * rect.width;
    const centerClientY = rect.top + (block.box.y + block.box.h / 2) * rect.height;
    const startPointerAngleDeg =
      Math.atan2(e.clientY - centerClientY, e.clientX - centerClientX) * (180 / Math.PI);

    onTransformStart?.();
    activeTransformRef.current = {
      kind,
      blockId: block.id,
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startBox: { ...block.box },
      startRotationDeg: block.style.rotationDeg,
      centerClientX,
      centerClientY,
      startPointerAngleDeg,
      overlayW: rect.width,
      overlayH: rect.height,
      didChange: false,
    };

    if (kind === 'rotate') {
      setActiveAngleReadout(Number(block.style.rotationDeg.toFixed(1)));
    }
  };

  const getNormPoint = (e: React.PointerEvent): { x: number; y: number } | null => {
    const el = overlayRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    if (tool === 'eyedropper' && baseCanvas) {
      const pt = getNormPoint(e);
      if (!pt) return;
      const ctx = baseCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      const px = Math.floor(pt.x * baseCanvas.width);
      const py = Math.floor(pt.y * baseCanvas.height);
      const data = ctx.getImageData(px, py, 1, 1).data;
      onSampleColor(rgbToHex(data[0], data[1], data[2]));
      return;
    }

    if (tool === 'draw-ocr') {
      const pt = getNormPoint(e);
      if (!pt) return;
      setDragStart(pt);
      setDragCurrent(pt);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }

    if (tool === 'brush') {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const pt = getNormPoint(e);
      if (!pt) return;
      e.preventDefault();
      brushPointsRef.current = [pt];
      setLiveBrushPoints([pt]);
      if (e.pointerType === 'mouse') {
        setBrushCursor(pt);
      }
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (tool === 'brush') {
      const pt = getNormPoint(e);
      if (pt && e.pointerType === 'mouse') {
        setBrushCursor(pt);
      }
      if (pt && brushPointsRef.current.length > 0) {
        const last = brushPointsRef.current[brushPointsRef.current.length - 1];
        // Tiny spacing filter keeps strokes silky smooth without redundant duplicate points
        if (Math.hypot(pt.x - last.x, pt.y - last.y) > 0.0012) {
          brushPointsRef.current = [...brushPointsRef.current, pt];
          setLiveBrushPoints(brushPointsRef.current);
        }
      }
      return;
    }

    if (tool === 'draw-ocr' && dragStart) {
      const pt = getNormPoint(e);
      if (pt) setDragCurrent(pt);
    }
  };

  const handlePointerUp = () => {
    if (tool === 'brush' && brushPointsRef.current.length > 0) {
      const finishedPoints = brushPointsRef.current;
      brushPointsRef.current = [];
      setLiveBrushPoints(null);
      onAddBrushStroke({
        id: `br_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        color: brushColor,
        thicknessPx: Math.max(2, Math.min(20, Math.round(brushThickness))),
        points: finishedPoints,
        layer: brushLayer,
        blockId: selectedBlockId,
      });
      return;
    }

    if (tool === 'draw-ocr' && dragStart && dragCurrent) {
      const x = Math.min(dragStart.x, dragCurrent.x);
      const y = Math.min(dragStart.y, dragCurrent.y);
      const w = Math.abs(dragCurrent.x - dragStart.x);
      const h = Math.abs(dragCurrent.y - dragStart.y);
      setDragStart(null);
      setDragCurrent(null);
      if (w > 0.01 && h > 0.008) {
        onDrawRegionComplete({ x, y, w, h });
      }
    }
  };

  // Compute CSS display dimensions preserving exact PDF aspect ratio
  const displayWidthPx = Math.round(pageState.widthPt * 1.333 * zoom);
  const displayHeightPx = Math.round(pageState.heightPt * 1.333 * zoom);
  const ptToDisplayPx = displayHeightPx / Math.max(1, pageState.heightPt);

  const selectionRect: BoundingBoxNorm | null =
    dragStart && dragCurrent
      ? {
          x: Math.min(dragStart.x, dragCurrent.x),
          y: Math.min(dragStart.y, dragCurrent.y),
          w: Math.abs(dragCurrent.x - dragStart.x),
          h: Math.abs(dragCurrent.y - dragStart.y),
        }
      : null;

  const selectedBlock =
    !compareOriginal && tool === 'select' && selectedBlockId
      ? pageState.blocks.find((b) => b.id === selectedBlockId) ?? null
      : null;

  const selectedPad = selectedBlock?.erasePad ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const hasVisibleCutPad =
    selectedPad.top > 0 || selectedPad.right > 0 || selectedPad.bottom > 0 || selectedPad.left > 0;

  return (
    <div className="flex-1 overflow-auto overscroll-contain canvas-backdrop p-3 sm:p-6 lg:p-8 pb-28 sm:pb-24">
      <div
        className="relative mx-auto bg-white shadow-[0_12px_36px_-10px_rgba(15,23,42,0.22),0_0_0_1px_rgba(15,23,42,0.06)] shrink-0"
        style={{
          width: displayWidthPx,
          height: displayHeightPx,
        }}
      >
        <canvas
          ref={displayCanvasRef}
          className="block w-full h-full select-none"
        />

        {/* Interactive Overlay Layer (kept LTR so normalized box math & drag directions match canvas pixels) */}
        <div
          ref={overlayRef}
          dir="ltr"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={() => {
            setBrushCursor(null);
            if (tool === 'brush' && brushPointsRef.current.length > 0) {
              handlePointerUp();
            }
          }}
          onPointerCancel={handlePointerUp}
          onClick={(e) => {
            if (tool === 'select' && e.target === overlayRef.current) {
              onSelectBlock(null);
            }
          }}
          className={`absolute inset-0 ${
            tool === 'brush'
              ? 'cursor-none touch-none'
              : tool === 'draw-ocr'
                ? 'cursor-crosshair touch-none'
                : tool === 'eyedropper'
                  ? 'cursor-crosshair touch-none'
                  : 'cursor-default'
          }`}
        >
          {/* Unselected clickable text areas */}
          {!compareOriginal &&
            tool === 'select' &&
            pageState.blocks.map((block: TextBlock) => {
              if (block.id === selectedBlockId) return null;
              const isHovered = block.id === hoveredId;
              const modified = isBlockModified(block);

              return (
                <button
                  key={block.id}
                  type="button"
                  aria-label={`تعديل النص: ${block.text}`}
                  onMouseEnter={() => setHoveredId(block.id)}
                  onMouseLeave={() => setHoveredId((prev) => (prev === block.id ? null : prev))}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectBlock(block.id);
                  }}
                  style={{
                    left: `${block.box.x * 100}%`,
                    top: `${block.box.y * 100}%`,
                    width: `${block.box.w * 100}%`,
                    height: `${block.box.h * 100}%`,
                    transform:
                      Math.abs(block.style.rotationDeg) > 0.3
                        ? `rotate(${block.style.rotationDeg}deg)`
                        : undefined,
                  }}
                  className={`absolute rounded-[2px] transition-colors duration-100 focus-visible:outline-none ${
                    isHovered
                      ? 'ring-1 ring-[#2563eb]/70 bg-[#2563eb]/[0.06]'
                      : modified
                        ? 'ring-1 ring-dashed ring-[#2563eb]/40 hover:ring-[#2563eb]'
                        : 'ring-1 ring-transparent hover:ring-[#2563eb]/60'
                  }`}
                />
              );
            })}

          {/* Exact outer cut-margin preview (strictly reflects user's Cut Outside margins) */}
          {selectedBlock && (hasVisibleCutPad || showCutMarginOutline) && (
            <div
              aria-hidden="true"
              style={{
                left: selectedBlock.box.x * displayWidthPx - selectedPad.left * ptToDisplayPx,
                top: selectedBlock.box.y * displayHeightPx - selectedPad.top * ptToDisplayPx,
                width:
                  selectedBlock.box.w * displayWidthPx +
                  (selectedPad.left + selectedPad.right) * ptToDisplayPx,
                height:
                  selectedBlock.box.h * displayHeightPx +
                  (selectedPad.top + selectedPad.bottom) * ptToDisplayPx,
              }}
              className="absolute border border-dashed border-amber-500 bg-amber-400/[0.06] pointer-events-none z-10"
            />
          )}

          {/* Direct transform box (move + 8-point resize + top rotation handle) */}
          {selectedBlock && (
            <div
              style={{
                left: `${selectedBlock.box.x * 100}%`,
                top: `${selectedBlock.box.y * 100}%`,
                width: `${selectedBlock.box.w * 100}%`,
                height: `${selectedBlock.box.h * 100}%`,
                transform: `rotate(${selectedBlock.style.rotationDeg}deg)`,
                transformOrigin: 'center center',
              }}
              onPointerDown={(e) => beginTransform(e, selectedBlock, 'move')}
              onClick={(e) => e.stopPropagation()}
              title="اسحب للتحريك، أو الأطراف لتغيير الحجم، أو المقبض العلوي للتدوير"
              className="absolute z-20 border-[1.5px] border-[#2563eb] bg-[#2563eb]/[0.03] cursor-move select-none touch-none"
            >
              {/* Rotation stem & knob */}
              <div className="absolute -top-8 sm:-top-6 left-1/2 -translate-x-1/2 flex flex-col items-center pointer-events-none">
                <div
                  onPointerDown={(e) => beginTransform(e, selectedBlock, 'rotate')}
                  title="اسحب للتدوير"
                  className="pointer-events-auto relative w-4 h-4 sm:w-3 sm:h-3 rounded-full bg-white border-[1.5px] border-[#2563eb] shadow-sm cursor-grab active:cursor-grabbing flex items-center justify-center hover:scale-110 transition-transform touch-none"
                >
                  <span className="absolute -inset-3 sm:-inset-1.5" />
                  {activeAngleReadout !== null && (
                    <span className="absolute left-5 sm:left-4 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded bg-[#111827] text-white text-[10px] font-mono-tabular whitespace-nowrap pointer-events-none shadow">
                      {activeAngleReadout.toFixed(1)}°
                    </span>
                  )}
                </div>
                <div className="w-px h-4 sm:h-3 bg-[#2563eb]" />
              </div>

              {/* 8 Resize handles (corners + edges) */}
              {HANDLE_DEFS.map((hd) => (
                <div
                  key={hd.id}
                  onPointerDown={(e) => beginTransform(e, selectedBlock, 'resize', hd.id)}
                  style={{ cursor: hd.cursor }}
                  className={`absolute ${hd.posClass} ${hd.shapeClass} bg-white border-[1.5px] border-[#2563eb] shadow-[0_1px_2px_rgba(15,23,42,0.2)] hover:bg-[#eff6ff] touch-none`}
                  title="تغيير الحجم"
                >
                  {/* Generous invisible hit area for effortless grabbing */}
                  <span className="absolute -inset-3.5 sm:-inset-2" />
                </div>
              ))}
            </div>
          )}

          {selectionRect && (
            <div
              style={{
                left: `${selectionRect.x * 100}%`,
                top: `${selectionRect.y * 100}%`,
                width: `${selectionRect.w * 100}%`,
                height: `${selectionRect.h * 100}%`,
              }}
              className="absolute border-2 border-[#2563eb] bg-[#2563eb]/10 pointer-events-none"
            />
          )}

          {/* Silky-smooth 60fps live brush stroke preview */}
          {liveBrushPoints && liveBrushPoints.length > 0 && (
            <svg
              aria-hidden="true"
              className="absolute inset-0 w-full h-full pointer-events-none z-20"
              viewBox={`0 0 ${displayWidthPx} ${displayHeightPx}`}
            >
              {liveBrushPoints.length === 1 ? (
                <circle
                  cx={liveBrushPoints[0].x * displayWidthPx}
                  cy={liveBrushPoints[0].y * displayHeightPx}
                  r={Math.max(1, (brushThickness * zoom) / 2)}
                  fill={brushColor}
                />
              ) : (
                <polyline
                  points={liveBrushPoints
                    .map((p) => `${p.x * displayWidthPx},${p.y * displayHeightPx}`)
                    .join(' ')}
                  fill="none"
                  stroke={brushColor}
                  strokeWidth={Math.max(1, brushThickness * zoom)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
            </svg>
          )}

          {/* Live circular brush cursor preview */}
          {tool === 'brush' && brushCursor && (
            <div
              aria-hidden="true"
              style={{
                left: brushCursor.x * displayWidthPx,
                top: brushCursor.y * displayHeightPx,
                width: Math.max(4, brushThickness * zoom),
                height: Math.max(4, brushThickness * zoom),
                backgroundColor: brushColor,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-[#111827]/70 shadow-[0_0_0_1px_rgba(255,255,255,0.85)] pointer-events-none z-30"
            />
          )}

          {compareOriginal && (
            <div dir="rtl" className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-md bg-[#111827]/90 text-white text-xs font-medium pointer-events-none">
              الملف الأصلي
            </div>
          )}

          {isAnalyzingRegion && (
            <div dir="rtl" className="absolute inset-0 bg-white/30 backdrop-blur-[1px] flex items-center justify-center pointer-events-none">
              <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-lg bg-[#111827] text-white text-xs font-medium shadow-lg">
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                جارٍ استخراج النص والتنسيق…
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
