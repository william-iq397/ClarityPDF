import type { TextBlock } from '../types/pdf';

export interface AlignmentGuideLine {
  orientation: 'vertical' | 'horizontal';
  /** Normalized 0..1 coordinate of the line (x for vertical, y for horizontal) */
  posNorm: number;
  /** Normalized 0..1 start along the perpendicular axis */
  spanStartNorm: number;
  /** Normalized 0..1 end along the perpendicular axis */
  spanEndNorm: number;
  /** Exact intersection marker points along the guide line (normalized 0..1) */
  markersNorm: number[];
  /** Whether this aligned to the page center axis */
  isPageCenter: boolean;
  /** Matched target block IDs */
  matchedBlockIds: string[];
}

export interface SnapAlignmentResult {
  /** Snapped box.x (0..1) */
  nx: number;
  /** Snapped box.y (0..1) */
  ny: number;
  /** Active Figma-style alignment guide lines */
  guides: AlignmentGuideLine[];
  /** IDs of other blocks currently aligned with the dragged block */
  alignedBlockIds: string[];
}

interface EffectiveRectPt {
  id: string;
  left: number;
  centerX: number;
  right: number;
  top: number;
  centerY: number;
  bottom: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function toEffectiveRectPt(
  block: TextBlock,
  pageWidthPt: number,
  pageHeightPt: number,
  overrideBoxX?: number,
  overrideBoxY?: number,
): EffectiveRectPt {
  const bx = overrideBoxX !== undefined ? overrideBoxX : block.box.x;
  const by = overrideBoxY !== undefined ? overrideBoxY : block.box.y;
  const left = bx * pageWidthPt + (block.offsetXPt || 0);
  const top = by * pageHeightPt + (block.offsetYPt || 0);
  const w = block.box.w * pageWidthPt;
  const h = block.box.h * pageHeightPt;
  return {
    id: block.id,
    left,
    centerX: left + w / 2,
    right: left + w,
    top,
    centerY: top + h / 2,
    bottom: top + h,
  };
}

/**
 * Computes Figma-grade precise vertical and horizontal smart alignment snapping
 * and exact segment guide lines in PDF points.
 */
export function computeSmartAlignment({
  draggedBlock,
  candidateBoxX,
  candidateBoxY,
  otherBlocks,
  pageWidthPt,
  pageHeightPt,
  snapThresholdPt,
  disableSnap = false,
}: {
  draggedBlock: TextBlock;
  candidateBoxX: number;
  candidateBoxY: number;
  otherBlocks: TextBlock[];
  pageWidthPt: number;
  pageHeightPt: number;
  snapThresholdPt: number;
  disableSnap?: boolean;
}): SnapAlignmentResult {
  const safeW = Math.max(1, pageWidthPt);
  const safeH = Math.max(1, pageHeightPt);
  const candX = clamp(candidateBoxX, 0, Math.max(0, 1 - draggedBlock.box.w));
  const candY = clamp(candidateBoxY, 0, Math.max(0, 1 - draggedBlock.box.h));

  if (disableSnap || (otherBlocks.length === 0 && safeW <= 1)) {
    return { nx: candX, ny: candY, guides: [], alignedBlockIds: [] };
  }

  const dragRect = toEffectiveRectPt(draggedBlock, safeW, safeH, candX, candY);
  const dragW = dragRect.right - dragRect.left;
  const dragH = dragRect.bottom - dragRect.top;
  const oxPt = draggedBlock.offsetXPt || 0;
  const oyPt = draggedBlock.offsetYPt || 0;

  const minAllowedLeftPt = oxPt;
  const maxAllowedLeftPt = (1 - draggedBlock.box.w) * safeW + oxPt;
  const minAllowedTopPt = oyPt;
  const maxAllowedTopPt = (1 - draggedBlock.box.h) * safeH + oyPt;

  const others = otherBlocks
    .filter((b) => b.id !== draggedBlock.id)
    .map((b) => toEffectiveRectPt(b, safeW, safeH));

  // --- 1. Find closest snap delta on X axis (Left / CenterX / Right) ---
  const dragXAnchors: Array<{ pos: number; toLeft: (targetPos: number) => number }> = [
    { pos: dragRect.left, toLeft: (t) => t },
    { pos: dragRect.centerX, toLeft: (t) => t - dragW / 2 },
    { pos: dragRect.right, toLeft: (t) => t - dragW },
  ];

  const xTargets: Array<{ pos: number; blockId: string | null }> = [
    { pos: safeW / 2, blockId: null },
  ];
  for (const o of others) {
    xTargets.push({ pos: o.left, blockId: o.id });
    xTargets.push({ pos: o.centerX, blockId: o.id });
    xTargets.push({ pos: o.right, blockId: o.id });
  }

  let bestDx = 0;
  let bestAbsDx = snapThresholdPt + 1e-6;
  for (const anchor of dragXAnchors) {
    for (const target of xTargets) {
      const dx = target.pos - anchor.pos;
      const absDx = Math.abs(dx);
      if (absDx <= snapThresholdPt && absDx < bestAbsDx) {
        const nextLeft = anchor.toLeft(target.pos);
        if (nextLeft >= minAllowedLeftPt - 0.5 && nextLeft <= maxAllowedLeftPt + 0.5) {
          bestAbsDx = absDx;
          bestDx = dx;
        }
      }
    }
  }

  // --- 2. Find closest snap delta on Y axis (Top / CenterY / Bottom) ---
  const dragYAnchors: Array<{ pos: number; toTop: (targetPos: number) => number }> = [
    { pos: dragRect.top, toTop: (t) => t },
    { pos: dragRect.centerY, toTop: (t) => t - dragH / 2 },
    { pos: dragRect.bottom, toTop: (t) => t - dragH },
  ];

  const yTargets: Array<{ pos: number; blockId: string | null }> = [
    { pos: safeH / 2, blockId: null },
  ];
  for (const o of others) {
    yTargets.push({ pos: o.top, blockId: o.id });
    yTargets.push({ pos: o.centerY, blockId: o.id });
    yTargets.push({ pos: o.bottom, blockId: o.id });
  }

  let bestDy = 0;
  let bestAbsDy = snapThresholdPt + 1e-6;
  for (const anchor of dragYAnchors) {
    for (const target of yTargets) {
      const dy = target.pos - anchor.pos;
      const absDy = Math.abs(dy);
      if (absDy <= snapThresholdPt && absDy < bestAbsDy) {
        const nextTop = anchor.toTop(target.pos);
        if (nextTop >= minAllowedTopPt - 0.5 && nextTop <= maxAllowedTopPt + 0.5) {
          bestAbsDy = absDy;
          bestDy = dy;
        }
      }
    }
  }

  const nx =
    bestAbsDx <= snapThresholdPt
      ? clamp((dragRect.left + bestDx - oxPt) / safeW, 0, Math.max(0, 1 - draggedBlock.box.w))
      : candX;
  const ny =
    bestAbsDy <= snapThresholdPt
      ? clamp((dragRect.top + bestDy - oyPt) / safeH, 0, Math.max(0, 1 - draggedBlock.box.h))
      : candY;

  const finalDrag = toEffectiveRectPt(draggedBlock, safeW, safeH, nx, ny);
  const epsPt = 0.2;

  const guides: AlignmentGuideLine[] = [];
  const alignedSet = new Set<string>();

  // --- 3. Collect all exact vertical guides matching finalDrag X positions ---
  const finalDragXValues = [finalDrag.left, finalDrag.centerX, finalDrag.right];
  const seenXKeys = new Set<string>();

  for (const dxVal of finalDragXValues) {
    const posKey = dxVal.toFixed(1);
    if (seenXKeys.has(posKey)) continue;

    const matchedOthers = others.filter(
      (o) =>
        Math.abs(o.left - dxVal) <= epsPt ||
        Math.abs(o.centerX - dxVal) <= epsPt ||
        Math.abs(o.right - dxVal) <= epsPt,
    );
    const matchesPageCenter = Math.abs(dxVal - safeW / 2) <= epsPt;

    if (matchedOthers.length === 0 && !matchesPageCenter) continue;
    seenXKeys.add(posKey);

    const yValues = [finalDrag.top, finalDrag.bottom];
    const markersPt = [finalDrag.top, finalDrag.bottom];
    const matchedIds: string[] = [];

    for (const o of matchedOthers) {
      matchedIds.push(o.id);
      alignedSet.add(o.id);
      yValues.push(o.top, o.bottom);
      markersPt.push(o.top, o.bottom);
    }

    const spanStartNorm = matchesPageCenter
      ? 0
      : clamp(Math.min(...yValues) / safeH, 0, 1);
    const spanEndNorm = matchesPageCenter
      ? 1
      : clamp(Math.max(...yValues) / safeH, 0, 1);

    guides.push({
      orientation: 'vertical',
      posNorm: clamp(dxVal / safeW, 0, 1),
      spanStartNorm,
      spanEndNorm,
      markersNorm: markersPt.map((y) => clamp(y / safeH, 0, 1)),
      isPageCenter: matchesPageCenter,
      matchedBlockIds: matchedIds,
    });
  }

  // --- 4. Collect all exact horizontal guides matching finalDrag Y positions ---
  const finalDragYValues = [finalDrag.top, finalDrag.centerY, finalDrag.bottom];
  const seenYKeys = new Set<string>();

  for (const dyVal of finalDragYValues) {
    const posKey = dyVal.toFixed(1);
    if (seenYKeys.has(posKey)) continue;

    const matchedOthers = others.filter(
      (o) =>
        Math.abs(o.top - dyVal) <= epsPt ||
        Math.abs(o.centerY - dyVal) <= epsPt ||
        Math.abs(o.bottom - dyVal) <= epsPt,
    );
    const matchesPageCenter = Math.abs(dyVal - safeH / 2) <= epsPt;

    if (matchedOthers.length === 0 && !matchesPageCenter) continue;
    seenYKeys.add(posKey);

    const xValues = [finalDrag.left, finalDrag.right];
    const markersPt = [finalDrag.left, finalDrag.right];
    const matchedIds: string[] = [];

    for (const o of matchedOthers) {
      matchedIds.push(o.id);
      alignedSet.add(o.id);
      xValues.push(o.left, o.right);
      markersPt.push(o.left, o.right);
    }

    const spanStartNorm = matchesPageCenter
      ? 0
      : clamp(Math.min(...xValues) / safeW, 0, 1);
    const spanEndNorm = matchesPageCenter
      ? 1
      : clamp(Math.max(...xValues) / safeW, 0, 1);

    guides.push({
      orientation: 'horizontal',
      posNorm: clamp(dyVal / safeH, 0, 1),
      spanStartNorm,
      spanEndNorm,
      markersNorm: markersPt.map((x) => clamp(x / safeW, 0, 1)),
      isPageCenter: matchesPageCenter,
      matchedBlockIds: matchedIds,
    });
  }

  return {
    nx,
    ny,
    guides,
    alignedBlockIds: Array.from(alignedSet),
  };
}
