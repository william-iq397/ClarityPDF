import React, { useEffect, useRef, useState } from 'react';
import type { BoundingBoxNorm, PageState, TextBlock } from '../types/pdf';
import { renderEditedBlockPatch } from '../lib/imageForensics';
import { isBlockModified } from '../lib/pdfEngine';

export type InteractionTool = 'select' | 'draw-ocr' | 'eyedropper';

interface PdfCanvasViewProps {
  pageState: PageState;
  baseCanvas: HTMLCanvasElement | null;
  zoom: number;
  selectedBlockId: string | null;
  tool: InteractionTool;
  compareOriginal: boolean;
  isAnalyzingRegion: boolean;
  onSelectBlock: (id: string | null) => void;
  onDrawRegionComplete: (box: BoundingBoxNorm) => void;
  onSampleColor: (hex: string) => void;
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export const PdfCanvasView: React.FC<PdfCanvasViewProps> = ({
  pageState,
  baseCanvas,
  zoom,
  selectedBlockId,
  tool,
  compareOriginal,
  isAnalyzingRegion,
  onSelectBlock,
  onDrawRegionComplete,
  onSampleColor,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);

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
  }, [baseCanvas, pageState.blocks, pageState.heightPt, compareOriginal]);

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
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (tool === 'draw-ocr' && dragStart) {
      const pt = getNormPoint(e);
      if (pt) setDragCurrent(pt);
    }
  };

  const handlePointerUp = () => {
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

  const selectionRect: BoundingBoxNorm | null =
    dragStart && dragCurrent
      ? {
          x: Math.min(dragStart.x, dragCurrent.x),
          y: Math.min(dragStart.y, dragCurrent.y),
          w: Math.abs(dragCurrent.x - dragStart.x),
          h: Math.abs(dragCurrent.y - dragStart.y),
        }
      : null;

  return (
    <div className="flex-1 overflow-auto canvas-backdrop flex items-start justify-center p-8">
      <div
        className="relative bg-white shadow-[0_12px_36px_-10px_rgba(15,23,42,0.22),0_0_0_1px_rgba(15,23,42,0.06)] shrink-0"
        style={{
          width: displayWidthPx,
          height: displayHeightPx,
        }}
      >
        <canvas
          ref={displayCanvasRef}
          className="block w-full h-full select-none"
        />

        {/* Interactive Overlay Layer */}
        <div
          ref={overlayRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onClick={(e) => {
            if (tool === 'select' && e.target === overlayRef.current) {
              onSelectBlock(null);
            }
          }}
          className={`absolute inset-0 ${
            tool === 'draw-ocr'
              ? 'cursor-crosshair'
              : tool === 'eyedropper'
                ? 'cursor-crosshair'
                : 'cursor-default'
          }`}
        >
          {!compareOriginal &&
            tool === 'select' &&
            pageState.blocks.map((block: TextBlock) => {
              const isSelected = block.id === selectedBlockId;
              const isHovered = block.id === hoveredId;
              const modified = isBlockModified(block);

              return (
                <button
                  key={block.id}
                  type="button"
                  aria-label={`Edit text: ${block.text}`}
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
                      Math.abs(block.style.rotationDeg) > 0.5
                        ? `rotate(${block.style.rotationDeg}deg)`
                        : undefined,
                  }}
                  className={`absolute rounded-[2px] transition-colors duration-100 focus-visible:outline-none ${
                    isSelected
                      ? 'ring-2 ring-[#2563eb] ring-offset-1 bg-[#2563eb]/[0.04]'
                      : isHovered
                        ? 'ring-1 ring-[#2563eb]/70 bg-[#2563eb]/[0.06]'
                        : modified
                          ? 'ring-1 ring-dashed ring-[#2563eb]/40 hover:ring-[#2563eb]'
                          : 'ring-1 ring-transparent hover:ring-[#2563eb]/60'
                  }`}
                />
              );
            })}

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

          {compareOriginal && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-md bg-[#111827]/90 text-white text-xs font-medium pointer-events-none">
              Original PDF
            </div>
          )}

          {isAnalyzingRegion && (
            <div className="absolute inset-0 bg-white/30 backdrop-blur-[1px] flex items-center justify-center pointer-events-none">
              <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-lg bg-[#111827] text-white text-xs font-medium shadow-lg">
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                Extracting exact text &amp; style…
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
