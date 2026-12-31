import type { BoundingBoxNorm, BrushStroke, TextBlock } from '../types/pdf';
import { containsArabicLetters, getFontCssFamily, isPureArabicDigits } from './fonts';
import { createWholePaperOverviewImage, measureAvailablePaperSpanPx } from './wholePaperContext';

interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface SampledRegionMetrics {
  bgHex: string;
  inkHex: string;
  inkOpacity: number;
  estimatedBlurPx: number;
  grainStdDev: number;
  isPhotoOrScan: boolean;
  hasBottomRule: boolean;
  detectedAngleDeg: number;
  originalInkHeightPx: number;
  estimatedHaloStrength: number;
  topBg: RGB;
  bottomBg: RGB;
  leftBg: RGB;
  rightBg: RGB;
  avgBg: RGB;
}

function rgbToHex(c: RGB): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function colorDist(a: RGB, b: RGB): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function medianChannel(values: number[], fallback = 255): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function quantileRgb(pixels: RGB[], q: number, fallback: RGB): RGB {
  if (pixels.length === 0) return fallback;
  const sorted = [...pixels].sort((a, b) => luminance(a.r, a.g, a.b) - luminance(b.r, b.g, b.b));
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q)));
  const start = Math.max(0, idx - Math.max(1, Math.floor(sorted.length * 0.06)));
  const end = Math.min(sorted.length, idx + Math.max(2, Math.floor(sorted.length * 0.06)));
  const slice = sorted.slice(start, end);
  return {
    r: medianChannel(slice.map((p) => p.r), fallback.r),
    g: medianChannel(slice.map((p) => p.g), fallback.g),
    b: medianChannel(slice.map((p) => p.b), fallback.b),
  };
}

function medianRgb(pixels: RGB[], fallback: RGB): RGB {
  if (pixels.length === 0) return fallback;
  return {
    r: medianChannel(pixels.map((p) => p.r), fallback.r),
    g: medianChannel(pixels.map((p) => p.g), fallback.g),
    b: medianChannel(pixels.map((p) => p.b), fallback.b),
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getLocalBgQuick(
  data: Uint8ClampedArray,
  cw: number,
  ch: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): RGB {
  const ring: RGB[] = [];
  const pad = Math.max(3, Math.min(12, Math.round(bh * 0.28)));
  const sample = (x: number, y: number) => {
    const cx = clamp(x, 0, cw - 1);
    const cy = clamp(y, 0, ch - 1);
    const i = (cy * cw + cx) * 4;
    ring.push({ r: data[i], g: data[i + 1], b: data[i + 2] });
  };
  const stepX = Math.max(1, Math.floor(bw / 40));
  for (let x = bx; x <= bx + bw; x += stepX) {
    sample(x, by - pad);
    sample(x, by + bh + pad);
  }
  const stepY = Math.max(1, Math.floor(bh / 16));
  for (let y = by; y <= by + bh; y += stepY) {
    sample(bx - pad, y);
    sample(bx + bw + pad, y);
  }
  return quantileRgb(ring, 0.72, { r: 255, g: 255, b: 255 });
}

/**
 * Expands/snaps a detected bounding box horizontally & vertically so clipped edge
 * digits or Arabic letters (like "٢٠" cut off on the left of "٢٠٢٤/١٢/٨") are never missed.
 */
export function snapBoxToInk(
  pageCanvas: HTMLCanvasElement,
  box: BoundingBoxNorm,
): BoundingBoxNorm {
  const ctx = pageCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return box;

  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const bx = clamp(Math.floor(box.x * cw), 0, cw - 2);
  const by = clamp(Math.floor(box.y * ch), 0, ch - 2);
  const bw = clamp(Math.ceil(box.w * cw), 4, cw - bx);
  const bh = clamp(Math.ceil(box.h * ch), 4, ch - by);

  // Read generous search window around box (up to 1.8*height left/right, 0.45*height up/down)
  const searchXPad = Math.max(16, Math.min(Math.round(cw * 0.16), Math.round(bh * 3.0)));
  const searchYPad = Math.max(6, Math.min(Math.round(ch * 0.04), Math.round(bh * 0.5)));

  const sx = clamp(bx - searchXPad, 0, cw - 1);
  const sy = clamp(by - searchYPad, 0, ch - 1);
  const ex = clamp(bx + bw + searchXPad, sx + 1, cw);
  const ey = clamp(by + bh + searchYPad, sy + 1, ch);
  const sw = ex - sx;
  const sh = ey - sy;

  const imgData = ctx.getImageData(sx, sy, sw, sh);
  const d = imgData.data;

  const localBg = getLocalBgQuick(d, sw, sh, bx - sx, by - sy, bw, bh);
  const bgLum = luminance(localBg.r, localBg.g, localBg.b);

  const isInk = (gx: number, gy: number): boolean => {
    const lx = gx - sx;
    const ly = gy - sy;
    if (lx < 0 || lx >= sw || ly < 0 || ly >= sh) return false;
    const i = (ly * sw + lx) * 4;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const dist = colorDist({ r, g, b }, localBg);
    const lum = luminance(r, g, b);
    // Reject overly bright JPEG ringing halos — only treat actual darker (or lighter on dark bg) strokes as ink
    if (bgLum > 110) {
      return dist > 38 && lum < bgLum - 26;
    }
    return dist > 38 && lum > bgLum + 26;
  };

  // Scan strictly inside the box's vertical band (never reach upward into the line above!)
  const bandPadY = 0;
  const colHasInk = (gx: number): boolean => {
    const y0 = Math.max(sy, by - bandPadY);
    const y1 = Math.min(ey - 1, by + bh + bandPadY);
    let hits = 0;
    for (let y = y0; y <= y1; y++) {
      if (isInk(gx, y)) hits++;
    }
    return hits >= 1;
  };

  const maxGapPx = Math.max(6, Math.round(bh * 0.42));

  // Walk LEFT only if the left edge is right near/touching ink (clipped character!)
  let newLeft = bx;
  let edgeTouchesInkLeft = false;
  for (let x = bx; x <= Math.min(bx + 6, bx + bw - 1); x++) {
    if (colHasInk(x)) {
      edgeTouchesInkLeft = true;
      break;
    }
  }
  if (edgeTouchesInkLeft || colHasInk(bx - 1) || colHasInk(bx - 2)) {
    let gap = 0;
    for (let x = bx - 1; x >= sx; x--) {
      if (colHasInk(x)) {
        newLeft = x;
        gap = 0;
      } else {
        gap++;
        if (gap > maxGapPx) break;
      }
    }
  }

  // Walk RIGHT similarly if the right edge clips a glyph
  let newRight = bx + bw;
  let edgeTouchesInkRight = false;
  for (let x = bx + bw - 1; x >= Math.max(bx, bx + bw - 6); x--) {
    if (colHasInk(x)) {
      edgeTouchesInkRight = true;
      break;
    }
  }
  if (edgeTouchesInkRight || colHasInk(bx + bw) || colHasInk(bx + bw + 1)) {
    let gap = 0;
    for (let x = bx + bw; x < ex; x++) {
      if (colHasInk(x)) {
        newRight = x + 1;
        gap = 0;
      } else {
        gap++;
        if (gap > maxGapPx) break;
      }
    }
  }

  // Do NOT jump vertically across whitespace into neighboring lines — only extend directly touching pixels (max 2px)
  const rowHasInk = (gy: number): boolean => {
    let hits = 0;
    for (let x = newLeft; x < newRight; x += Math.max(1, Math.floor((newRight - newLeft) / 80))) {
      if (isInk(x, gy)) hits++;
    }
    return hits >= 1;
  };

  let newTop = by;
  let newBottom = by + bh;
  if (rowHasInk(by)) {
    for (let y = by - 1; y >= Math.max(sy, by - 3); y--) {
      if (rowHasInk(y)) {
        newTop = y;
      } else {
        break;
      }
    }
  }
  if (rowHasInk(by + bh - 1)) {
    for (let y = by + bh; y < Math.min(ey, by + bh + 3); y++) {
      if (rowHasInk(y)) {
        newBottom = y + 1;
      } else {
        break;
      }
    }
  }

  // Zero artificial padding so neighboring lines/borders are never clipped
  const finalL = clamp(newLeft, 0, cw - 4);
  const finalT = clamp(newTop, 0, ch - 4);
  const finalR = clamp(newRight, finalL + 4, cw);
  const finalB = clamp(newBottom, finalT + 4, ch);

  return {
    x: finalL / cw,
    y: finalT / ch,
    w: (finalR - finalL) / cw,
    h: (finalB - finalT) / ch,
  };
}

/**
 * Projection-variance skew detector: finds the exact rotation angle (-9°..+9°)
 * of a photographed/scanned line of text to ±0.25° precision.
 */
function detectLineSkewDeg(
  data: Uint8ClampedArray,
  sw: number,
  sh: number,
  avgBg: RGB,
): number {
  const bgLum = luminance(avgBg.r, avgBg.g, avgBg.b);
  const darkOnLight = bgLum > 110;

  // Collect sparse coordinates of strong ink pixels
  const inkPts: Array<{ x: number; y: number; w: number }> = [];
  const stepX = Math.max(1, Math.floor(sw / 160));
  const stepY = Math.max(1, Math.floor(sh / 55));

  for (let y = 0; y < sh; y += stepY) {
    for (let x = 0; x < sw; x += stepX) {
      const i = (y * sw + x) * 4;
      const lum = luminance(data[i], data[i + 1], data[i + 2]);
      const diff = darkOnLight ? bgLum - lum : lum - bgLum;
      if (diff > 32) {
        inkPts.push({ x: x - sw / 2, y: y - sh / 2, w: diff });
      }
    }
  }

  // Need enough horizontal spread to reliably measure baseline slope
  if (inkPts.length < 25 || sw < sh * 1.4) return 0;

  let bestAngle = 0;
  let bestScore = -1;
  const bins = Math.max(16, Math.min(120, Math.round(sh)));
  const rowTotals = new Float32Array(bins);

  // Coarse + fine sweep
  for (let deg = -8; deg <= 8; deg += 0.25) {
    const rad = (-deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    rowTotals.fill(0);

    for (let k = 0; k < inkPts.length; k++) {
      const p = inkPts[k];
      const ry = p.x * sinA + p.y * cosA + bins / 2;
      const bi = Math.floor(ry);
      if (bi >= 0 && bi < bins) {
        rowTotals[bi] += p.w;
      }
    }

    // Score = sum of squares of horizontal projection (sharper line = higher peaks!)
    let sumSq = 0;
    for (let b = 0; b < bins; b++) {
      sumSq += rowTotals[b] * rowTotals[b];
    }
    if (sumSq > bestScore) {
      bestScore = sumSq;
      bestAngle = deg;
    }
  }

  // Verify the winning tilt actually improves sharpness meaningfully vs 0°
  const rad0 = 0;
  rowTotals.fill(0);
  for (let k = 0; k < inkPts.length; k++) {
    const bi = Math.floor(inkPts[k].y + bins / 2 + rad0);
    if (bi >= 0 && bi < bins) rowTotals[bi] += inkPts[k].w;
  }
  let zeroScore = 0;
  for (let b = 0; b < bins; b++) zeroScore += rowTotals[b] * rowTotals[b];

  if (Math.abs(bestAngle) < 0.6 || bestScore < zeroScore * 1.06) {
    return 0;
  }
  return Number(bestAngle.toFixed(2));
}

/**
 * Measures the tight vertical ink height along the de-skewed axis of the text line
 * so replacement glyphs match the exact physical pixel height of the original text.
 */
function measureDeSkewedInkHeight(
  data: Uint8ClampedArray,
  sw: number,
  sh: number,
  avgBg: RGB,
  angleDeg: number,
): number {
  const bgLum = luminance(avgBg.r, avgBg.g, avgBg.b);
  const darkOnLight = bgLum > 110;
  const rad = (-angleDeg * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);

  const ys: number[] = [];
  const stepX = Math.max(1, Math.floor(sw / 180));
  const bgThreshold = Math.max(22, Math.min(30, bgLum * 0.13));
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x += stepX) {
      const i = (y * sw + x) * 4;
      const lum = luminance(data[i], data[i + 1], data[i + 2]);
      const diff = darkOnLight ? bgLum - lum : lum - bgLum;
      if (diff > bgThreshold) {
        const ry = (x - sw / 2) * sinA + (y - sh / 2) * cosA;
        ys.push(ry);
      }
    }
  }
  if (ys.length < 10) return Math.max(6, sh * 0.78);
  ys.sort((a, b) => a - b);
  // Reject only single-pixel dust outliers (0.5%..99.5%) so real ascender tips and dots are never trimmed
  const pLow = ys[Math.floor(ys.length * 0.005)];
  const pHigh = ys[Math.floor(ys.length * 0.995)];
  return Math.max(6, pHigh - pLow + 1);
}

/**
 * Measures tight ink width, height, and stroke fill ratio (heaviness) along the de-skewed line axis.
 */
function measureOriginalInkMetrics(
  pageCanvas: HTMLCanvasElement,
  box: BoundingBoxNorm,
  avgBg: RGB,
  angleDeg: number,
): { inkWidthPx: number; inkHeightPx: number; inkAreaRatio: number } {
  const ctx = pageCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { inkWidthPx: 20, inkHeightPx: 14, inkAreaRatio: 0.25 };
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const bx = clamp(Math.floor(box.x * cw), 0, cw - 2);
  const by = clamp(Math.floor(box.y * ch), 0, ch - 2);
  const bw = clamp(Math.ceil(box.w * cw), 4, cw - bx);
  const bh = clamp(Math.ceil(box.h * ch), 4, ch - by);
  const data = ctx.getImageData(bx, by, bw, bh).data;

  const bgLum = luminance(avgBg.r, avgBg.g, avgBg.b);
  const darkOnLight = bgLum > 110;
  const rad = (-angleDeg * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);

  const xs: number[] = [];
  const ys: number[] = [];
  let inkWeightSum = 0;
  let totalSampled = 0;
  // Keep vertical sampling dense (1px on standard line boxes) so thin ascender/descender tips are never skipped
  const stepY = bh <= 140 ? 1 : Math.max(1, Math.floor(bh / 90));
  const stepX = bw <= 220 ? 1 : Math.max(1, Math.floor(bw / 160));
  const diffThresh = Math.max(22, Math.min(30, bgLum * 0.13));

  for (let y = 0; y < bh; y += stepY) {
    for (let x = 0; x < bw; x += stepX) {
      totalSampled++;
      const i = (y * bw + x) * 4;
      const lum = luminance(data[i], data[i + 1], data[i + 2]);
      const diff = darkOnLight ? bgLum - lum : lum - bgLum;
      if (diff > diffThresh) {
        const rx = (x - bw / 2) * cosA - (y - bh / 2) * sinA;
        const ry = (x - bw / 2) * sinA + (y - bh / 2) * cosA;
        xs.push(rx);
        ys.push(ry);
        inkWeightSum += clamp(diff / Math.max(40, darkOnLight ? bgLum : 255 - bgLum), 0.2, 1);
      }
    }
  }

  if (xs.length < 6 || ys.length < 6 || totalSampled === 0) {
    return { inkWidthPx: bw * 0.9, inkHeightPx: bh * 0.78, inkAreaRatio: 0.25 };
  }

  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  const xLo = xs[Math.floor(xs.length * 0.005)];
  const xHi = xs[Math.floor(xs.length * 0.995)];
  const yLo = ys[Math.floor(ys.length * 0.005)];
  const yHi = ys[Math.floor(ys.length * 0.995)];
  const inkW = Math.max(4, xHi - xLo + 1);
  const inkH = Math.max(6, yHi - yLo + 1);
  const tightAreaInSamples = (inkW * inkH) / Math.max(1, stepX * stepY);
  const inkAreaRatio = clamp(inkWeightSum / Math.max(1, tightAreaInSamples), 0.08, 0.78);

  return { inkWidthPx: inkW, inkHeightPx: inkH, inkAreaRatio };
}

/**
 * Samples the actual rendered PDF page canvas around and inside a text bounding box
 * to clone the true background, ink color, paper grain, optical blur, JPEG ringing halo,
 * skew angle, and exact physical ink height.
 */
export function sampleBlockPixels(
  pageCanvas: HTMLCanvasElement,
  box: BoundingBoxNorm,
  hintBg?: string,
): SampledRegionMetrics {
  const ctx = pageCanvas.getContext('2d', { willReadFrequently: true });
  const fallbackWhite: RGB = { r: 255, g: 255, b: 255 };
  const fallbackInk: RGB = { r: 24, g: 24, b: 27 };

  if (!ctx) {
    return {
      bgHex: hintBg || '#ffffff',
      inkHex: '#18181b',
      inkOpacity: 1,
      estimatedBlurPx: 0,
      grainStdDev: 0,
      isPhotoOrScan: false,
      hasBottomRule: false,
      detectedAngleDeg: 0,
      originalInkHeightPx: 14,
      estimatedHaloStrength: 0,
      topBg: fallbackWhite,
      bottomBg: fallbackWhite,
      leftBg: fallbackWhite,
      rightBg: fallbackWhite,
      avgBg: fallbackWhite,
    };
  }

  const cw = pageCanvas.width;
  const ch = pageCanvas.height;

  const bx = clamp(Math.floor(box.x * cw), 0, cw - 2);
  const by = clamp(Math.floor(box.y * ch), 0, ch - 2);
  const bw = clamp(Math.ceil(box.w * cw), 4, cw - bx);
  const bh = clamp(Math.ceil(box.h * ch), 4, ch - by);

  const ringPad = Math.max(4, Math.min(18, Math.round(bh * 0.32)));
  const sx = clamp(bx - ringPad, 0, cw - 1);
  const sy = clamp(by - ringPad, 0, ch - 1);
  const ex = clamp(bx + bw + ringPad, sx + 1, cw);
  const ey = clamp(by + bh + ringPad, sy + 1, ch);
  const sw = ex - sx;
  const sh = ey - sy;

  const imgData = ctx.getImageData(sx, sy, sw, sh);
  const data = imgData.data;

  const getPx = (gx: number, gy: number): RGB => {
    const lx = clamp(gx - sx, 0, sw - 1);
    const ly = clamp(gy - sy, 0, sh - 1);
    const i = (ly * sw + lx) * 4;
    return { r: data[i], g: data[i + 1], b: data[i + 2] };
  };

  const topPx: RGB[] = [];
  const bottomPx: RGB[] = [];
  const leftPx: RGB[] = [];
  const rightPx: RGB[] = [];
  const allRing: RGB[] = [];

  for (let x = bx; x < bx + bw; x += Math.max(1, Math.floor(bw / 60))) {
    const t = getPx(x, Math.max(sy, by - Math.max(2, Math.floor(ringPad * 0.6))));
    const b = getPx(x, Math.min(ey - 1, by + bh + Math.max(2, Math.floor(ringPad * 0.6))));
    topPx.push(t);
    bottomPx.push(b);
    allRing.push(t, b);
  }
  for (let y = by; y < by + bh; y += Math.max(1, Math.floor(bh / 30))) {
    const l = getPx(Math.max(sx, bx - Math.max(2, Math.floor(ringPad * 0.6))), y);
    const r = getPx(Math.min(ex - 1, bx + bw + Math.max(2, Math.floor(ringPad * 0.6))), y);
    leftPx.push(l);
    rightPx.push(r);
    allRing.push(l, r);
  }

  const dominantBg = quantileRgb(allRing, 0.72, fallbackWhite);
  const bgLum = luminance(dominantBg.r, dominantBg.g, dominantBg.b);

  const keepClean = (arr: RGB[]): RGB[] => {
    const filtered = arr.filter((p) => colorDist(p, dominantBg) < 40);
    return filtered.length >= 3 ? filtered : arr;
  };

  const topBg = medianRgb(keepClean(topPx), dominantBg);
  const bottomBg = medianRgb(keepClean(bottomPx), dominantBg);
  const leftBg = medianRgb(keepClean(leftPx), dominantBg);
  const rightBg = medianRgb(keepClean(rightPx), dominantBg);
  const avgBg = medianRgb([topBg, bottomBg, leftBg, rightBg], dominantBg);

  // Measure real paper grain standard deviation from clean border pixels
  const cleanRing = allRing.filter((p) => colorDist(p, avgBg) < 32);
  let grainStdDev = 0;
  if (cleanRing.length > 6) {
    const lums = cleanRing.map((p) => luminance(p.r, p.g, p.b));
    const mean = lums.reduce((s, v) => s + v, 0) / lums.length;
    const variance = lums.reduce((s, v) => s + (v - mean) * (v - mean), 0) / lums.length;
    grainStdDev = Math.min(20, Math.sqrt(variance));
  }

  const isTintedPaper = colorDist(avgBg, fallbackWhite) > 14;
  const isPhotoOrScan = grainStdDev > 1.8 || isTintedPaper;

  // Extract inner box slice for skew, ink height, ink color, and JPEG halo measurement
  const innerData = ctx.getImageData(bx, by, bw, bh).data;
  const detectedAngleDeg = detectLineSkewDeg(innerData, bw, bh, avgBg);
  const originalInkHeightPx = measureDeSkewedInkHeight(innerData, bw, bh, avgBg, detectedAngleDeg);

  // Sample ink color & ringing halo
  const interiorDiffs: Array<{ px: RGB; dist: number; lum: number }> = [];
  let brightHaloHits = 0;
  let totalChecked = 0;

  for (let y = 0; y < bh; y += Math.max(1, Math.floor(bh / 40))) {
    for (let x = 0; x < bw; x += Math.max(1, Math.floor(bw / 100))) {
      const i = (y * bw + x) * 4;
      const px = { r: innerData[i], g: innerData[i + 1], b: innerData[i + 2] };
      const dist = colorDist(px, avgBg);
      const lum = luminance(px.r, px.g, px.b);
      totalChecked++;
      if (bgLum > 110 && lum > bgLum + 18) {
        brightHaloHits++;
      }
      if (dist > 22 && (bgLum > 110 ? lum < bgLum - 20 : lum > bgLum + 20)) {
        interiorDiffs.push({ px, dist, lum });
      }
    }
  }

  let inkColor: RGB = bgLum > 128 ? fallbackInk : fallbackWhite;
  let inkOpacity = 1;
  let estimatedBlurPx = 0;

  if (interiorDiffs.length > 4) {
    interiorDiffs.sort((a, b) => b.dist - a.dist);
    // Sample darkest 6% core pixels (avoid gray anti-aliased fringes pulling ink lighter!)
    const coreCount = Math.max(2, Math.floor(interiorDiffs.length * 0.06));
    const corePixels = interiorDiffs.slice(0, coreCount).map((d) => d.px);
    inkColor = medianRgb(corePixels, inkColor);

    const maxDist = interiorDiffs[0].dist;
    const midCount = interiorDiffs.filter((d) => d.dist > maxDist * 0.25 && d.dist < maxDist * 0.72).length;
    const fringeRatio = midCount / interiorDiffs.length;
    // Keep blur gentle so strokes retain a crisp dark core matching the original scan
    if (isPhotoOrScan && fringeRatio > 0.38) {
      estimatedBlurPx = clamp((fringeRatio - 0.35) * 0.65, 0.08, 0.36);
    } else if (fringeRatio > 0.48 && grainStdDev > 2.0) {
      estimatedBlurPx = clamp((fringeRatio - 0.45) * 0.55, 0.06, 0.28);
    }

    if (bgLum > 140 && maxDist < 135) {
      inkOpacity = clamp(0.8 + (maxDist / 135) * 0.2, 0.8, 1);
    } else {
      inkOpacity = 1;
    }
  }

  const estimatedHaloStrength =
    totalChecked > 0 && isPhotoOrScan
      ? clamp((brightHaloHits / totalChecked) * 5.0, 0, 0.8)
      : 0;

  // Detect horizontal table rule right along bottom edge
  let darkBottomHits = 0;
  let totalBottomSamples = 0;
  const ruleY = clamp(by + bh + 1, sy, ey - 1);
  for (let x = bx; x < Math.min(ex, bx + bw); x += Math.max(1, Math.floor(bw / 40))) {
    totalBottomSamples++;
    if (colorDist(getPx(x, ruleY), avgBg) > 55) {
      darkBottomHits++;
    }
  }
  const hasBottomRule = totalBottomSamples > 4 && darkBottomHits / totalBottomSamples > 0.78;

  return {
    bgHex: rgbToHex(avgBg),
    inkHex: rgbToHex(inkColor),
    inkOpacity,
    estimatedBlurPx: Number(estimatedBlurPx.toFixed(2)),
    grainStdDev,
    isPhotoOrScan,
    hasBottomRule,
    detectedAngleDeg,
    originalInkHeightPx,
    estimatedHaloStrength,
    topBg,
    bottomBg,
    leftBg,
    rightBg,
    avgBg,
  };
}

/**
 * Inpaints ONLY the old text/ink/halo pixels inside the patch canvas using REAL
 * adjacent clean paper texture cloned from immediately above/below the text line.
 * Leaves EVERY clean background pixel 100% original — zero visible rectangular patch!
 */
function inpaintInkWithRealPaperTexture(
  pageCanvas: HTMLCanvasElement,
  patchLeftBase: number,
  patchTopBase: number,
  patchWBase: number,
  patchHBase: number,
  metrics: SampledRegionMetrics,
  angleDeg: number,
  padPx: { top: number; right: number; bottom: number; left: number },
): HTMLCanvasElement {
  const pw = Math.max(4, Math.ceil(patchWBase));
  const ph = Math.max(4, Math.ceil(patchHBase));
  const out = document.createElement('canvas');
  out.width = pw;
  out.height = ph;
  const octx = out.getContext('2d', { willReadFrequently: true })!;

  const pctx = pageCanvas.getContext('2d', { willReadFrequently: true })!;
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;

  // Start with the 100% EXACT ORIGINAL pixels inside this region
  const origPatch = pctx.getImageData(
    clamp(Math.floor(patchLeftBase), 0, cw - 1),
    clamp(Math.floor(patchTopBase), 0, ch - 1),
    clamp(pw, 1, cw - Math.floor(patchLeftBase)),
    clamp(ph, 1, ch - Math.floor(patchTopBase)),
  );
  octx.putImageData(origPatch, 0, 0);

  const img = octx.getImageData(0, 0, pw, ph);
  const d = img.data;
  const avgBg = metrics.avgBg;
  const bgLum = luminance(avgBg.r, avgBg.g, avgBg.b);
  const darkOnLight = bgLum > 110;

  // Rotated-line corridor mask: protects corners outside a sloped line from touching neighboring lines
  // Widens automatically when the user explicitly adds top/bottom cut margin.
  const rad = (-angleDeg * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);
  const extraVertPad = Math.max(padPx.top, padPx.bottom);
  const halfLineH = Math.max(4, metrics.originalInkHeightPx * 0.58 + 2) + extraVertPad;
  const cx = pw / 2;
  const cy = ph / 2;
  const inRotatedBand = (x: number, y: number): boolean => {
    if (Math.abs(angleDeg) < 0.4) return true;
    const ry = (x - cx) * sinA + (y - cy) * cosA;
    return Math.abs(ry) <= halfLineH;
  };

  // Build binary ink mask (true = part of old text OR JPEG halo ring around text)
  const rawMask = new Uint8Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      if (!inRotatedBand(x, y)) continue;
      const i = (y * pw + x) * 4;
      const px = { r: d[i], g: d[i + 1], b: d[i + 2] };
      const dist = colorDist(px, avgBg);
      const lum = luminance(px.r, px.g, px.b);
      const isDarkInk = darkOnLight ? lum < bgLum - 20 : lum > bgLum + 20;
      const isStrongDiff = dist > 26;
      if (isDarkInk || isStrongDiff) {
        rawMask[y * pw + x] = 1;
      }
    }
  }

  // Protect any dark component touching the exact TOP or BOTTOM outer border (neighbor line intrusion!)
  // Wait: only protect components that stay shallow near the edge (height <= 30% of patch height) so we
  // never accidentally skip an actual ascender/dot of the edited line if the box was super tight.
  const protectedMask = new Uint8Array(pw * ph);
  const visited = new Uint8Array(pw * ph);
  const maxForeignH = Math.max(3, Math.floor(ph * 0.28));

  const tryProtectBorderComponent = (startX: number, startY: number, isTop: boolean) => {
    const startIdx = startY * pw + startX;
    if (!rawMask[startIdx] || visited[startIdx]) return;
    const comp: number[] = [];
    const stack: number[] = [startIdx];
    visited[startIdx] = 1;
    let maxDepth = 0;
    while (stack.length > 0) {
      const idx = stack.pop()!;
      const x = idx % pw;
      const y = (idx - x) / pw;
      const depth = isTop ? y : ph - 1 - y;
      if (depth > maxDepth) maxDepth = depth;
      comp.push(idx);
      const nbrs = [idx - 1, idx + 1, idx - pw, idx + pw];
      for (const n of nbrs) {
        if (n < 0 || n >= pw * ph) continue;
        const nx = n % pw;
        if (Math.abs(nx - x) > 1) continue;
        if (rawMask[n] && !visited[n]) {
          visited[n] = 1;
          stack.push(n);
        }
      }
    }
    if (maxDepth <= maxForeignH) {
      for (const idx of comp) {
        protectedMask[idx] = 1;
        rawMask[idx] = 0;
      }
    }
  };

  for (let x = 0; x < pw; x++) {
    if (padPx.top <= 0.5) tryProtectBorderComponent(x, 0, true);
    if (padPx.bottom <= 0.5) tryProtectBorderComponent(x, ph - 1, false);
  }

  // Dilate remaining target ink mask tightly (1-2px) ONLY inside the rotated band & never over protected pixels!
  const dilateR = metrics.isPhotoOrScan ? 2 : 1;
  const mask = new Uint8Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      if (rawMask[y * pw + x]) {
        const y0 = Math.max(0, y - dilateR);
        const y1 = Math.min(ph - 1, y + dilateR);
        const x0 = Math.max(0, x - dilateR);
        const x1 = Math.min(pw - 1, x + dilateR);
        for (let yy = y0; yy <= y1; yy++) {
          for (let xx = x0; xx <= x1; xx++) {
            const ni = yy * pw + xx;
            if (!protectedMask[ni] && inRotatedBand(xx, yy)) {
              mask[ni] = 1;
            }
          }
        }
      }
    }
  }

  // Sample real clean texture donor band immediately above and below the patch
  const donorBandH = Math.max(12, Math.min(36, Math.round(ph * 0.75)));
  const topDonorY = clamp(Math.floor(patchTopBase) - donorBandH - 3, 0, Math.max(0, ch - donorBandH));
  const botDonorY = clamp(Math.floor(patchTopBase) + ph + 3, 0, Math.max(0, ch - donorBandH));
  const donorX = clamp(Math.floor(patchLeftBase), 0, Math.max(0, cw - pw));
  const donorW = clamp(pw, 1, cw - donorX);

  const topDonor = pctx.getImageData(donorX, topDonorY, donorW, donorBandH).data;
  const botDonor = pctx.getImageData(donorX, botDonorY, donorW, donorBandH).data;

  // Build quick clean luminance filter so we NEVER copy ink from an adjacent line (like "No : 31015382"!)
  const pickCleanDonorPx = (x: number, y: number): RGB => {
    const cx = clamp(x, 0, donorW - 1);
    // Prefer alternating real paper rows from top/bottom donors that are clean background pixels
    const attempts = [
      { buf: botDonor, dy: (y * 3 + 2) % donorBandH },
      { buf: topDonor, dy: (y * 3 + 5) % donorBandH },
      { buf: botDonor, dy: (y + 7) % donorBandH },
      { buf: topDonor, dy: (donorBandH - 1 - (y % donorBandH)) },
    ];
    for (const a of attempts) {
      const idx = (a.dy * donorW + cx) * 4;
      const p: RGB = { r: a.buf[idx], g: a.buf[idx + 1], b: a.buf[idx + 2] };
      if (colorDist(p, avgBg) < Math.max(24, metrics.grainStdDev * 3.4)) {
        return p;
      }
    }
    // Search slightly left/right inside donor strip for nearest real paper pixel
    for (let dx = -10; dx <= 10; dx += 2) {
      const sx = clamp(cx + dx, 0, donorW - 1);
      const dy = y % donorBandH;
      const idx = (dy * donorW + sx) * 4;
      const p: RGB = { r: botDonor[idx], g: botDonor[idx + 1], b: botDonor[idx + 2] };
      if (colorDist(p, avgBg) < Math.max(24, metrics.grainStdDev * 3.4)) {
        return p;
      }
    }
    return avgBg;
  };

  // Replace ONLY masked ink/halo pixels with real neighboring clean paper pixels,
  // preserving subtle smooth vertical & horizontal lighting drift!
  for (let y = 0; y < ph; y++) {
    const ty = y / Math.max(1, ph - 1);
    for (let x = 0; x < pw; x++) {
      const idx = y * pw + x;
      if (!mask[idx]) continue;

      const donorPx = pickCleanDonorPx(x, y);
      const tx = x / Math.max(1, pw - 1);
      // Slight gentle local lighting correction towards patch edge medians
      const localTargetR =
        (metrics.topBg.r * (1 - ty) + metrics.bottomBg.r * ty) * 0.55 +
        (metrics.leftBg.r * (1 - tx) + metrics.rightBg.r * tx) * 0.45;
      const localTargetG =
        (metrics.topBg.g * (1 - ty) + metrics.bottomBg.g * ty) * 0.55 +
        (metrics.leftBg.g * (1 - tx) + metrics.rightBg.g * tx) * 0.45;
      const localTargetB =
        (metrics.topBg.b * (1 - ty) + metrics.bottomBg.b * ty) * 0.55 +
        (metrics.leftBg.b * (1 - tx) + metrics.rightBg.b * tx) * 0.45;

      // Blend real texture grain deviation around local lighting color
      const grainR = donorPx.r - avgBg.r;
      const grainG = donorPx.g - avgBg.g;
      const grainB = donorPx.b - avgBg.b;

      const pi = idx * 4;
      d[pi] = clamp(localTargetR + grainR, 0, 255);
      d[pi + 1] = clamp(localTargetG + grainG, 0, 255);
      d[pi + 2] = clamp(localTargetB + grainB, 0, 255);
      d[pi + 3] = 255;
    }
  }

  octx.putImageData(img, 0, 0);
  return out;
}

/**
 * Measures the actual rendered vertical ink height (in px) of a string at a reference font size
 * so we can match the exact physical pixel height of the original document text!
 */
function measureRenderedInkHeightPx(
  text: string,
  fontWeight: number,
  italic: boolean,
  cssFamily: string,
  refFontPx = 64,
): number {
  const sample = (text || '٢٠٢٤8A').slice(0, 24);
  const c = document.createElement('canvas');
  c.width = 1000;
  c.height = 180;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.font = `${italic ? 'italic ' : ''}${fontWeight} ${refFontPx}px ${cssFamily}`;
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(sample, 10, 90);

  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let minY = c.height;
  let maxY = 0;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (d[(y * c.width + x) * 4 + 3] > 96) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxY <= minY) return refFontPx * 0.72;
  return maxY - minY + 1;
}

/**
 * Deterministic tiny pseudo-random generator for reproducible subtle ink grain.
 */
function seededNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export interface RenderedPatch {
  canvas: HTMLCanvasElement;
  normX: number;
  normY: number;
  normW: number;
  normH: number;
}

/**
 * Erases ONLY the original text at `block.originalBox ?? block.box` using real paper-texture inpainting.
 * Used when the user drags/moves a block so the old spot is wiped cleanly before drawing at the new box.
 */
export function renderOriginalBoxErasePatch(
  pageCanvas: HTMLCanvasElement,
  block: TextBlock,
  pageHeightPt: number,
): RenderedPatch | null {
  if (!block.eraseBackground) return null;
  const originBox = block.originalBox ?? block.box;
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const ptToBasePx = ch / pageHeightPt;

  const baseW = Math.max(8, originBox.w * cw);
  const baseH = Math.max(8, originBox.h * ch);
  const metrics = sampleBlockPixels(pageCanvas, originBox, block.bgColorHint);
  const pad = block.erasePad ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const padLeftPx = Math.max(0, pad.left * ptToBasePx);
  const padRightPx = Math.max(0, pad.right * ptToBasePx);
  const padTopPx = Math.max(0, pad.top * ptToBasePx);
  const padBottomPx = Math.max(0, pad.bottom * ptToBasePx);

  const effectiveAngle =
    block.userRotated || Math.abs(block.style.rotationDeg) > 0.25
      ? block.style.rotationDeg
      : metrics.detectedAngleDeg;

  const patchLeftBase = clamp(originBox.x * cw - padLeftPx, 0, cw - 6);
  const patchTopBase = clamp(originBox.y * ch - padTopPx, 0, ch - 6);
  const patchWBase = clamp(baseW + padLeftPx + padRightPx, 8, cw - patchLeftBase);
  const patchHBase = clamp(baseH + padTopPx + padBottomPx, 8, ch - patchTopBase);

  const erased = inpaintInkWithRealPaperTexture(
    pageCanvas,
    patchLeftBase,
    patchTopBase,
    patchWBase,
    patchHBase,
    metrics,
    effectiveAngle,
    { top: padTopPx, right: padRightPx, bottom: padBottomPx, left: padLeftPx },
  );

  return {
    canvas: erased,
    normX: patchLeftBase / cw,
    normY: patchTopBase / ch,
    normW: patchWBase / cw,
    normH: patchHBase / ch,
  };
}

/**
 * Renders a single edited or moved text block into a seamless patch canvas that clones:
 * - Real untouched paper texture via ink-mask inpainting (zero rectangular seam!)
 * - Exact de-skewed rotation angle of the original line
 * - Exact physical pixel glyph height of the original text
 * - Exact ink color, raised black point, edge softness, JPEG ringing halo, and camera grain
 */
export function renderEditedBlockPatch(
  pageCanvas: HTMLCanvasElement,
  block: TextBlock,
  pageHeightPt: number,
  dpiScale = 2.0,
  options?: { transparentBackground?: boolean; otherBlocks?: TextBlock[] },
): RenderedPatch {
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const transparentBg = Boolean(options?.transparentBackground);
  const metricsBox = block.originalBox ?? block.box;

  const baseW = Math.max(8, block.box.w * cw);
  const baseH = Math.max(8, block.box.h * ch);
  const ptToBasePx = ch / pageHeightPt;

  const offsetXPx = block.offsetXPt * ptToBasePx;
  const offsetYPx = block.offsetYPt * ptToBasePx;

  const metrics = sampleBlockPixels(pageCanvas, metricsBox, block.bgColorHint);

  // Strict user-controlled cut margins outside the selected box (default 0 on every side)
  const pad = block.erasePad ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const padLeftPx = transparentBg ? Math.max(6, Math.abs(offsetXPx) + 4) : Math.max(0, pad.left * ptToBasePx);
  const padRightPx = transparentBg ? Math.max(6, Math.abs(offsetXPx) + 4) : Math.max(0, pad.right * ptToBasePx);
  const padTopPx = transparentBg ? Math.max(6, Math.abs(offsetYPx) + 4) : Math.max(0, pad.top * ptToBasePx);
  const padBottomPx = transparentBg ? Math.max(6, Math.abs(offsetYPx) + 4) : Math.max(0, pad.bottom * ptToBasePx);

  const effectiveAngle =
    block.userRotated || Math.abs(block.style.rotationDeg) > 0.25
      ? block.style.rotationDeg
      : metrics.detectedAngleDeg;

  const cssFamily = getFontCssFamily(block.style.fontFamily);
  const fontSpec = (px: number) =>
    `${block.style.italic ? 'italic ' : ''}${block.style.fontWeight} ${px}px ${cssFamily}`;

  // Use user's fontSizePt relative to pageHeightPt directly (calibrated against whole paper + original ink!)
  const fontSizeBasePx = Math.max(4, block.style.fontSizePt * ptToBasePx);
  const lines = block.text.split(/\r?\n/);

  const eraseLeftBase = clamp(block.box.x * cw - padLeftPx, 0, cw - 6);
  const eraseTopBase = clamp(block.box.y * ch - padTopPx, 0, ch - 6);
  const eraseWBase = clamp(baseW + padLeftPx + padRightPx, 8, cw - eraseLeftBase);
  const eraseHBase = clamp(
    baseH + padTopPx + padBottomPx + (lines.length > 1 ? (lines.length - 1) * fontSizeBasePx * block.style.lineHeight : 0),
    8,
    ch - eraseTopBase,
  );

  // On scanned/photographed PDFs, render at 1.0x NATIVE pixel pitch so edges match adjacent lines.
  const isPhotoRender = block.source !== 'native' && metrics.isPhotoOrScan;
  const renderScale = isPhotoRender ? 1.0 : Math.max(1.0, dpiScale);

  // Measure rendered width at FULL 100% target fontSizePt first
  const measureCtx = document.createElement('canvas').getContext('2d')!;
  let effectiveFontSizeScaled = fontSizeBasePx * renderScale;
  measureCtx.font = fontSpec(effectiveFontSizeScaled);
  if ('letterSpacing' in measureCtx && Math.abs(block.style.letterSpacingPt) > 0.001) {
    (measureCtx as any).letterSpacing = `${block.style.letterSpacingPt * ptToBasePx * renderScale}px`;
  }

  let maxLineWidthScaled = 0;
  for (const line of lines) {
    const w = measureCtx.measureText(line || ' ').width;
    if (w > maxLineWidthScaled) maxLineWidthScaled = w;
  }
  const maxLineWidthBase = maxLineWidthScaled / renderScale;

  // Whole-paper perspective: measure real blank paper clearance to the LEFT & RIGHT of block.box
  // before colliding with table borders, neighbor words, or margins!
  const span = measureAvailablePaperSpanPx(pageCanvas, block.box, options?.otherBlocks, block.id);
  let maxExpandableBaseW = baseW;
  let overflowLeftBase = 0;
  let overflowRightBase = 0;

  if (maxLineWidthBase > baseW * 1.01) {
    if (block.style.align === 'right') {
      maxExpandableBaseW = baseW + span.freeLeftPx;
      overflowLeftBase = Math.min(span.freeLeftPx, Math.max(0, maxLineWidthBase - baseW + 4));
    } else if (block.style.align === 'left') {
      maxExpandableBaseW = baseW + span.freeRightPx;
      overflowRightBase = Math.min(span.freeRightPx, Math.max(0, maxLineWidthBase - baseW + 4));
    } else {
      const symHalf = Math.min(span.freeLeftPx, span.freeRightPx);
      maxExpandableBaseW = baseW + symHalf * 2;
      const halfNeed = Math.max(0, (maxLineWidthBase - baseW) / 2 + 4);
      overflowLeftBase = Math.min(span.freeLeftPx, halfNeed);
      overflowRightBase = Math.min(span.freeRightPx, halfNeed);
    }
  }

  const maxAllowedWidthScaled = Math.max(maxExpandableBaseW * renderScale, 10);
  let horizontalScale = 1;
  // ONLY shrink gently if edited text STILL exceeds ALL open blank paper space on its cell/row!
  if (
    block.fitMode === 'auto' &&
    block.text !== block.originalText &&
    maxLineWidthScaled > maxAllowedWidthScaled * 1.04
  ) {
    const ratio = maxAllowedWidthScaled / maxLineWidthScaled;
    if (ratio >= 0.85) {
      horizontalScale = ratio;
    } else {
      horizontalScale = 0.86;
      effectiveFontSizeScaled = effectiveFontSizeScaled * clamp((ratio / 0.86) * 1.02, 0.72, 1);
    }
  }

  // Union of original erase rect + expanded text drawing bounds (never erasing outside eraseRect!)
  const rotExtraYBase =
    Math.abs(effectiveAngle) > 0.2
      ? Math.ceil(Math.sin((Math.abs(effectiveAngle) * Math.PI) / 180) * ((overflowLeftBase + overflowRightBase + baseW) * 0.5))
      : 0;
  const textLeftBase = clamp(block.box.x * cw + offsetXPx - overflowLeftBase - 3, 0, cw - 6);
  const textRightBase = clamp((block.box.x + block.box.w) * cw + offsetXPx + overflowRightBase + 3, textLeftBase + 8, cw);
  const textTopBase = clamp(block.box.y * ch + offsetYPx - rotExtraYBase - 2, 0, ch - 6);
  const textBotBase = clamp(
    block.box.y * ch +
      offsetYPx +
      baseH +
      rotExtraYBase +
      (lines.length > 1 ? (lines.length - 1) * fontSizeBasePx * block.style.lineHeight : 0) +
      2,
    textTopBase + 8,
    ch,
  );

  const patchLeftBase = Math.min(eraseLeftBase, textLeftBase);
  const patchTopBase = Math.min(eraseTopBase, textTopBase);
  const patchRightBase = Math.max(eraseLeftBase + eraseWBase, textRightBase);
  const patchBotBase = Math.max(eraseTopBase + eraseHBase, textBotBase);
  const patchWBase = clamp(patchRightBase - patchLeftBase, 8, cw - patchLeftBase);
  const patchHBase = clamp(patchBotBase - patchTopBase, 8, ch - patchTopBase);

  const outW = Math.max(2, Math.ceil(patchWBase * renderScale));
  const outH = Math.max(2, Math.ceil(patchHBase * renderScale));
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true })!;

  if (!transparentBg) {
    // 1. REAL-PAPER-TEXTURE INPAINTING strictly inside eraseRect (leaving overflow area transparent!)
    let bgBaseCanvas: HTMLCanvasElement;
    if (block.eraseBackground) {
      bgBaseCanvas = inpaintInkWithRealPaperTexture(
        pageCanvas,
        eraseLeftBase,
        eraseTopBase,
        eraseWBase,
        eraseHBase,
        metrics,
        effectiveAngle,
        { top: padTopPx, right: padRightPx, bottom: padBottomPx, left: padLeftPx },
      );
    } else {
      bgBaseCanvas = document.createElement('canvas');
      bgBaseCanvas.width = Math.max(2, Math.ceil(eraseWBase));
      bgBaseCanvas.height = Math.max(2, Math.ceil(eraseHBase));
      const bctx = bgBaseCanvas.getContext('2d')!;
      bctx.drawImage(
        pageCanvas,
        eraseLeftBase,
        eraseTopBase,
        eraseWBase,
        eraseHBase,
        0,
        0,
        bgBaseCanvas.width,
        bgBaseCanvas.height,
      );
    }
    const bgDestX = (eraseLeftBase - patchLeftBase) * renderScale;
    const bgDestY = (eraseTopBase - patchTopBase) * renderScale;
    ctx.drawImage(bgBaseCanvas, bgDestX, bgDestY, eraseWBase * renderScale, eraseHBase * renderScale);
  }

  // 2. Render text on an isolated layer anchored cleanly to block.box inside patch canvas
  const textLayer = document.createElement('canvas');
  textLayer.width = outW;
  textLayer.height = outH;
  const tctx = textLayer.getContext('2d', { willReadFrequently: true })!;

  const innerBoxX = (block.box.x * cw - patchLeftBase + offsetXPx) * renderScale;
  const innerBoxY = (block.box.y * ch - patchTopBase + offsetYPx) * renderScale;
  const innerBoxW = baseW * renderScale;
  const innerBoxH = baseH * renderScale;

  tctx.save();
  tctx.translate(innerBoxX + innerBoxW / 2, innerBoxY + innerBoxH / 2);
  if (Math.abs(effectiveAngle) > 0.15) {
    tctx.rotate((effectiveAngle * Math.PI) / 180);
  }
  if (horizontalScale !== 1) {
    tctx.scale(horizontalScale, 1);
  }

  tctx.font = fontSpec(effectiveFontSizeScaled);
  tctx.fillStyle = block.style.color || metrics.inkHex;
  tctx.globalAlpha = clamp(block.style.opacity, 0.25, 1);
  tctx.direction = block.style.direction;
  tctx.textBaseline = 'middle';

  if ('letterSpacing' in tctx && Math.abs(block.style.letterSpacingPt) > 0.001) {
    (tctx as any).letterSpacing = `${block.style.letterSpacingPt * ptToBasePx * renderScale}px`;
  }

  let anchorX = 0;
  if (block.style.align === 'left') {
    tctx.textAlign = 'left';
    anchorX = -(innerBoxW / 2) / horizontalScale;
  } else if (block.style.align === 'right') {
    tctx.textAlign = 'right';
    anchorX = (innerBoxW / 2) / horizontalScale;
  } else {
    tctx.textAlign = 'center';
    anchorX = 0;
  }

  const lineStepPx = effectiveFontSizeScaled * block.style.lineHeight;
  const startY = -((lines.length - 1) * lineStepPx) / 2;

  for (let i = 0; i < lines.length; i++) {
    tctx.fillText(lines[i], anchorX, startY + i * lineStepPx);
  }
  tctx.restore();

  // 3. Match subtle camera JPEG bright halo ONLY on scanned/photo PDFs
  if (isPhotoRender && metrics.estimatedHaloStrength > 0.12 && block.style.grainStrength > 0.15) {
    const haloCanvas = document.createElement('canvas');
    haloCanvas.width = outW;
    haloCanvas.height = outH;
    const hctx = haloCanvas.getContext('2d')!;
    hctx.drawImage(textLayer, 0, 0);
    hctx.globalCompositeOperation = 'source-in';
    const hr = clamp(metrics.avgBg.r + 32, 0, 255);
    const hg = clamp(metrics.avgBg.g + 32, 0, 255);
    const hb = clamp(metrics.avgBg.b + 32, 0, 255);
    hctx.fillStyle = `rgb(${Math.round(hr)},${Math.round(hg)},${Math.round(hb)})`;
    hctx.fillRect(0, 0, outW, outH);
    ctx.save();
    ctx.globalAlpha = clamp(metrics.estimatedHaloStrength * 0.42, 0.1, 0.32);
    ctx.filter = 'blur(0.9px)';
    ctx.drawImage(haloCanvas, 0, 0);
    ctx.restore();
  }

  // 4. Composite text with measured subtle optical softness (preserving crisp dark inner stroke)
  ctx.save();
  if (block.style.blurPx > 0.04) {
    ctx.filter = `blur(${(block.style.blurPx * renderScale * 0.5).toFixed(2)}px)`;
  }
  ctx.drawImage(textLayer, 0, 0);
  ctx.restore();

  // 5. Add authentic camera grain modulation ONLY on scanned/photo PDFs when enabled
  if (isPhotoRender && block.style.grainStrength > 0.05) {
    const imgData = ctx.getImageData(0, 0, outW, outH);
    const tData = textLayer.getContext('2d')!.getImageData(0, 0, outW, outH).data;
    const d = imgData.data;
    const amp = Math.min(18, Math.max(4, metrics.grainStdDev * block.style.grainStrength * 1.3));
    for (let i = 0; i < d.length; i += 4) {
      if (tData[i + 3] > 60 && d[i + 3] > 80) {
        const n = (seededNoise(i * 0.29 + 3.7) - 0.5) * 2 * amp;
        d[i] = clamp(d[i] + n, 0, 255);
        d[i + 1] = clamp(d[i + 1] + n, 0, 255);
        d[i + 2] = clamp(d[i + 2] + n, 0, 255);
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  return {
    canvas: outCanvas,
    normX: patchLeftBase / cw,
    normY: patchTopBase / ch,
    normW: patchWBase / cw,
    normH: patchHBase / ch,
  };
}

/**
 * Calibrates exact PDF point fontSize so the rendered glyphs' physical vertical ink height
 * matches the original photographed/scanned glyph height inside the document!
 */
export function calibrateExactFontSizePt(
  text: string,
  fontWeight: number,
  italic: boolean,
  fontFamilyId: string,
  originalInkHeightPx: number,
  pageCanvasHeight: number,
  pageHeightPt: number,
): number {
  const cssFamily = getFontCssFamily(fontFamilyId);
  const refPx = 64;
  const renderedRefInkH = measureRenderedInkHeightPx(text, fontWeight, italic, cssFamily, refPx);
  const scaleFactor = refPx / Math.max(10, renderedRefInkH);
  const targetFontPx = originalInkHeightPx * scaleFactor;
  const pt = (targetFontPx / Math.max(1, pageCanvasHeight)) * pageHeightPt;
  return Math.max(5.5, Math.min(120, Number(pt.toFixed(1))));
}

/**
 * Compares candidate font weights & rendered metrics directly against the original box pixels
 * so the initial extracted style closely matches the original stroke heaviness, height, and span.
 */
export function autoCalibrateStyleToOriginal(
  pageCanvas: HTMLCanvasElement,
  box: BoundingBoxNorm,
  text: string,
  fontFamilyId: string,
  candidateWeight: number,
  italic: boolean,
  avgBg: RGB,
  angleDeg: number,
  pageHeightPt: number,
  isPhotoOrScan: boolean,
): { fontWeight: number; fontSizePt: number; letterSpacingPt: number } {
  const firstLine = (text || '').split(/\r?\n/)[0]?.trim() || text || '٢٠٢٤';
  const lineCount = Math.max(1, (text || '').split(/\r?\n/).length);
  const orig = measureOriginalInkMetrics(pageCanvas, box, avgBg, angleDeg);
  const targetLineInkH = orig.inkHeightPx / lineCount;
  const cssFamily = getFontCssFamily(fontFamilyId);

  const weights = isPhotoOrScan ? [300, 400, 500, 600] : [300, 400, 500, 600, 700];
  let bestWeight = clamp(Math.round(candidateWeight / 100) * 100, 300, isPhotoOrScan ? 600 : 700);
  let bestScore = Infinity;
  let bestRefInkH = 44;
  let bestRefInkW = 80;

  const refPx = 64;
  const c = document.createElement('canvas');
  c.width = 960;
  c.height = 180;
  const ctx = c.getContext('2d', { willReadFrequently: true });

  if (ctx) {
    for (const w of weights) {
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.font = `${italic ? 'italic ' : ''}${w} ${refPx}px ${cssFamily}`;
      ctx.fillStyle = '#000000';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      const sample = firstLine.slice(0, 18);
      ctx.fillText(sample, 16, 90);

      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let minX = c.width;
      let maxX = 0;
      let minY = c.height;
      let maxY = 0;
      let alphaSum = 0;

      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const a = d[(y * c.width + x) * 4 + 3];
          if (a > 64) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
            alphaSum += a / 255;
          }
        }
      }

      if (maxX <= minX || maxY <= minY) continue;
      const rw = maxX - minX + 1;
      const rh = maxY - minY + 1;
      const areaRatio = alphaSum / (rw * rh);

      // Balance stroke-heaviness match against gentle prior toward OCR's weight hint
      const densityDiff = Math.abs(areaRatio - orig.inkAreaRatio);
      const weightPrior = Math.abs(w - candidateWeight) / 1400;
      const score = densityDiff + weightPrior;

      if (score < bestScore) {
        bestScore = score;
        bestWeight = w;
        bestRefInkH = rh;
        bestRefInkW = rw;
      }
    }
  }

  const fontSizePt = calibrateExactFontSizePt(
    firstLine,
    bestWeight,
    italic,
    fontFamilyId,
    targetLineInkH,
    pageCanvas.height,
    pageHeightPt,
  );

  // Calibrate gentle letterSpacing ONLY on non-joining scripts (digits or Latin, NEVER Arabic words!)
  let letterSpacingPt = 0;
  const isNonJoining =
    lineCount === 1 &&
    firstLine.length >= 2 &&
    !containsArabicLetters(firstLine) &&
    (isPureArabicDigits(firstLine) || /^[A-Za-z0-9\s/\-.:,]+$/.test(firstLine));

  if (isNonJoining && bestRefInkH > 10 && bestRefInkW > 10) {
    const scaleFactor = targetLineInkH / bestRefInkH;
    const expectedRenderedW = bestRefInkW * scaleFactor;
    const deltaPx = orig.inkWidthPx - expectedRenderedW;
    const ptPerPx = pageHeightPt / Math.max(1, pageCanvas.height);
    const perGapPt = (deltaPx / Math.max(1, firstLine.length - 1)) * ptPerPx;
    if (Math.abs(perGapPt) >= 0.15) {
      letterSpacingPt = Number(clamp(perGapPt, -1.5, 1.5).toFixed(2));
    }
  }

  return { fontWeight: bestWeight, fontSizePt, letterSpacingPt };
}

/**
 * Draws freehand background color brush strokes onto a canvas context at the exact page scale.
 */
export function renderBrushStrokesToCanvas(
  ctx: CanvasRenderingContext2D,
  strokes: BrushStroke[] | undefined,
  canvasW: number,
  canvasH: number,
  pageWidthPt: number,
  layerFilter?: 'below' | 'above',
): void {
  if (!strokes || strokes.length === 0) return;
  const displayRefW = Math.max(1, pageWidthPt * 1.333);
  const thicknessScale = canvasW / displayRefW;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const stroke of strokes) {
    if (layerFilter && stroke.layer !== layerFilter) continue;
    if (!stroke.points || stroke.points.length === 0) continue;

    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = Math.max(1, stroke.thicknessPx * thicknessScale);
    ctx.beginPath();
    const p0 = stroke.points[0];
    ctx.moveTo(p0.x * canvasW, p0.y * canvasH);
    if (stroke.points.length === 1) {
      ctx.lineTo(p0.x * canvasW + 0.01, p0.y * canvasH + 0.01);
    } else {
      for (let i = 1; i < stroke.points.length; i++) {
        const pt = stroke.points[i];
        ctx.lineTo(pt.x * canvasW, pt.y * canvasH);
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Renders a single brush stroke to a tightly cropped transparent PNG canvas
 * for lossless surgical stamping onto vector PDFs via pdf-lib.
 */
export function renderSingleBrushStrokePatch(
  stroke: BrushStroke,
  pageCanvasW: number,
  pageCanvasH: number,
  pageWidthPt: number,
): RenderedPatch | null {
  if (!stroke.points || stroke.points.length === 0) return null;
  const displayRefW = Math.max(1, pageWidthPt * 1.333);
  const scale = pageCanvasW / displayRefW;
  const strokeW = Math.max(1.5, stroke.thicknessPx * scale);
  const pad = Math.ceil(strokeW * 0.8 + 2);

  let minX = pageCanvasW;
  let maxX = 0;
  let minY = pageCanvasH;
  let maxY = 0;
  for (const p of stroke.points) {
    const px = p.x * pageCanvasW;
    const py = p.y * pageCanvasH;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const sx = clamp(Math.floor(minX - pad), 0, pageCanvasW - 2);
  const sy = clamp(Math.floor(minY - pad), 0, pageCanvasH - 2);
  const ex = clamp(Math.ceil(maxX + pad), sx + 2, pageCanvasW);
  const ey = clamp(Math.ceil(maxY + pad), sy + 2, pageCanvasH);
  const pw = ex - sx;
  const ph = ey - sy;

  const c = document.createElement('canvas');
  c.width = pw;
  c.height = ph;
  const ctx = c.getContext('2d')!;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.lineWidth = strokeW;
  ctx.beginPath();
  ctx.moveTo(stroke.points[0].x * pageCanvasW - sx, stroke.points[0].y * pageCanvasH - sy);
  if (stroke.points.length === 1) {
    ctx.lineTo(
      stroke.points[0].x * pageCanvasW - sx + 0.01,
      stroke.points[0].y * pageCanvasH - sy + 0.01,
    );
  } else {
    for (let i = 1; i < stroke.points.length; i++) {
      ctx.lineTo(stroke.points[i].x * pageCanvasW - sx, stroke.points[i].y * pageCanvasH - sy);
    }
  }
  ctx.stroke();

  return {
    canvas: c,
    normX: sx / pageCanvasW,
    normY: sy / pageCanvasH,
    normW: pw / pageCanvasW,
    normH: ph / pageCanvasH,
  };
}

/**
 * Captures zoomed BEFORE (original unmodified) and AFTER (current live edited) context crops
 * around a block so the AI visual agent can directly compare stroke thickness, shape,
 * darkness, tilt, spacing, and alignment against neighboring original words.
 */
export function captureBeforeAfterCrops(
  pageCanvas: HTMLCanvasElement,
  block: TextBlock,
  pageHeightPt: number,
  brushStrokes?: BrushStroke[],
  pageWidthPt?: number,
  otherBlocks?: TextBlock[],
): { beforeDataUrl: string; afterDataUrl: string; fullPageDataUrl: string } {
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const padX = Math.max(36, Math.round(block.box.h * ch * 2.2));
  const padY = Math.max(24, Math.round(block.box.h * ch * 1.35));

  const sx = clamp(Math.floor(block.box.x * cw) - padX, 0, cw - 10);
  const sy = clamp(Math.floor(block.box.y * ch) - padY, 0, ch - 10);
  const ex = clamp(Math.ceil((block.box.x + block.box.w) * cw) + padX, sx + 10, cw);
  const ey = clamp(Math.ceil((block.box.y + block.box.h) * ch) + padY, sy + 10, ch);
  const sw = ex - sx;
  const sh = ey - sy;

  // Upscale tiny crops gently so the vision model can inspect fine stroke shapes clearly
  const scale = Math.min(3, Math.max(1, 560 / Math.max(sw, sh)));
  const outW = Math.max(16, Math.round(sw * scale));
  const outH = Math.max(16, Math.round(sh * scale));

  const beforeCanvas = document.createElement('canvas');
  beforeCanvas.width = outW;
  beforeCanvas.height = outH;
  beforeCanvas.getContext('2d')!.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  // Composite live edited patch (+ brush strokes) onto a temp copy of pageCanvas
  const composite = renderPageAfterCompositeCanvas(
    pageCanvas,
    [block],
    pageHeightPt,
    brushStrokes,
    pageWidthPt,
    otherBlocks ?? [],
  );

  const afterCanvas = document.createElement('canvas');
  afterCanvas.width = outW;
  afterCanvas.height = outH;
  afterCanvas.getContext('2d')!.drawImage(composite, sx, sy, sw, sh, 0, 0, outW, outH);

  const fullPageDataUrl = createWholePaperOverviewImage(pageCanvas, block.box, 580, 0.56);

  return {
    beforeDataUrl: beforeCanvas.toDataURL('image/jpeg', 0.88),
    afterDataUrl: afterCanvas.toDataURL('image/jpeg', 0.88),
    fullPageDataUrl,
  };
}

function blockWasMovedOrResized(block: TextBlock): boolean {
  const ob = block.originalBox;
  if (!ob) return false;
  return (
    Math.abs(block.box.x - ob.x) > 0.0004 ||
    Math.abs(block.box.y - ob.y) > 0.0004 ||
    Math.abs(block.box.w - ob.w) > 0.0004 ||
    Math.abs(block.box.h - ob.h) > 0.0004
  );
}

/**
 * Composites all modified blocks and brush strokes onto a clean copy of the original page canvas
 * so every before/after export comparison matches the exact exported PDF appearance.
 */
export function renderPageAfterCompositeCanvas(
  pageCanvas: HTMLCanvasElement,
  modifiedBlocks: TextBlock[],
  pageHeightPt: number,
  brushStrokes?: BrushStroke[],
  pageWidthPt?: number,
  allPageBlocks?: TextBlock[],
): HTMLCanvasElement {
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const composite = document.createElement('canvas');
  composite.width = cw;
  composite.height = ch;
  const cctx = composite.getContext('2d')!;
  cctx.drawImage(pageCanvas, 0, 0);

  if (brushStrokes && brushStrokes.length > 0 && pageWidthPt) {
    renderBrushStrokesToCanvas(cctx, brushStrokes, cw, ch, pageWidthPt, 'below');
  }

  // First erase original boxes for any moved/resized blocks
  for (const block of modifiedBlocks) {
    if (!blockWasMovedOrResized(block) || !block.eraseBackground) continue;
    const erasePatch = renderOriginalBoxErasePatch(pageCanvas, block, pageHeightPt);
    if (erasePatch) {
      cctx.drawImage(
        erasePatch.canvas,
        erasePatch.normX * cw,
        erasePatch.normY * ch,
        erasePatch.normW * cw,
        erasePatch.normH * ch,
      );
    }
  }

  // Stamp all modified blocks cleanly
  for (const block of modifiedBlocks) {
    const moved = blockWasMovedOrResized(block);
    const patch = renderEditedBlockPatch(pageCanvas, block, pageHeightPt, 1.5, {
      transparentBackground: moved,
      otherBlocks: allPageBlocks,
    });
    cctx.drawImage(
      patch.canvas,
      patch.normX * cw,
      patch.normY * ch,
      patch.normW * cw,
      patch.normH * ch,
    );
  }

  if (brushStrokes && brushStrokes.length > 0 && pageWidthPt) {
    renderBrushStrokesToCanvas(cctx, brushStrokes, cw, ch, pageWidthPt, 'above');
  }

  return composite;
}

/**
 * Crops identical padded before/after comparison thumbnails from original and composited page canvases.
 */
export function captureRegionComparisonPair(
  beforePageCanvas: HTMLCanvasElement,
  afterPageCanvas: HTMLCanvasElement,
  regionNorm: BoundingBoxNorm,
  padXNorm = 0.03,
  padYNorm = 0.025,
): { beforeDataUrl: string; afterDataUrl: string } {
  const cw = beforePageCanvas.width;
  const ch = beforePageCanvas.height;

  const padX = Math.max(28, Math.round(regionNorm.h * ch * 1.4), Math.round(padXNorm * cw));
  const padY = Math.max(22, Math.round(regionNorm.h * ch * 1.15), Math.round(padYNorm * ch));

  const sx = clamp(Math.floor(regionNorm.x * cw) - padX, 0, cw - 12);
  const sy = clamp(Math.floor(regionNorm.y * ch) - padY, 0, ch - 12);
  const ex = clamp(Math.ceil((regionNorm.x + regionNorm.w) * cw) + padX, sx + 12, cw);
  const ey = clamp(Math.ceil((regionNorm.y + regionNorm.h) * ch) + padY, sy + 12, ch);
  const sw = ex - sx;
  const sh = ey - sy;

  const maxTarget = 620;
  const minTarget = 260;
  const scale =
    Math.max(sw, sh) < minTarget
      ? Math.min(2.6, minTarget / Math.max(1, sw, sh))
      : Math.max(sw, sh) > maxTarget
        ? maxTarget / Math.max(sw, sh)
        : 1;

  const outW = Math.max(24, Math.round(sw * scale));
  const outH = Math.max(24, Math.round(sh * scale));

  const beforeCanvas = document.createElement('canvas');
  beforeCanvas.width = outW;
  beforeCanvas.height = outH;
  const bctx = beforeCanvas.getContext('2d')!;
  bctx.imageSmoothingEnabled = true;
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(beforePageCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  const afterCanvas = document.createElement('canvas');
  afterCanvas.width = outW;
  afterCanvas.height = outH;
  const actx = afterCanvas.getContext('2d')!;
  actx.imageSmoothingEnabled = true;
  actx.imageSmoothingQuality = 'high';
  actx.drawImage(afterPageCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

  return {
    beforeDataUrl: beforeCanvas.toDataURL('image/jpeg', 0.9),
    afterDataUrl: afterCanvas.toDataURL('image/jpeg', 0.9),
  };
}


