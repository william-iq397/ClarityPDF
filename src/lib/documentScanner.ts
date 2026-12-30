import { PDFDocument } from 'pdf-lib';

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export type ScanEnhanceMode = 'color-original' | 'color-white' | 'bw';

export interface PointNorm {
  x: number; // 0..1
  y: number; // 0..1
}

/** Ordered clockwise: top-left, top-right, bottom-right, bottom-left */
export type DocumentQuad = [PointNorm, PointNorm, PointNorm, PointNorm];

export interface ScanDetectionResult {
  needsScan: boolean;
  reasons: string[];
  score: number;
  metrics: {
    bgMean: number;
    bgSpread: number;
    bgSatMean: number;
    cornerDrop: number;
    darkBorderRatio: number;
  };
}

export interface DetectedPaperResult {
  corners: DocumentQuad;
  foundQuad: boolean;
  paperRgb: [number, number, number];
}

export const FULL_IMAGE_QUAD: DocumentQuad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export function isImageFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  if (IMAGE_MIME_TYPES.has(mime)) return true;
  const name = file.name.toLowerCase();
  return IMAGE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

export function isPdfFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  return mime === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

export function isSupportedDocumentFile(file: File): boolean {
  return isPdfFile(file) || isImageFile(file);
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Decodes an uploaded image into an HTMLCanvasElement (respecting EXIF orientation when supported)
 * and downscales huge camera photos cleanly to keep memory & processing snappy.
 */
export async function loadImageToCanvas(file: File, maxLongSide = 2200): Promise<HTMLCanvasElement> {
  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource;
  let cleanup: () => void = () => {};

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      width = bitmap.width;
      height = bitmap.height;
      drawSource = bitmap;
      cleanup = () => bitmap.close();
    } catch {
      const fallback = await loadViaHtmlImage(file);
      width = fallback.img.naturalWidth || fallback.img.width;
      height = fallback.img.naturalHeight || fallback.img.height;
      drawSource = fallback.img;
      cleanup = fallback.cleanup;
    }
  } else {
    const fallback = await loadViaHtmlImage(file);
    width = fallback.img.naturalWidth || fallback.img.width;
    height = fallback.img.naturalHeight || fallback.img.height;
    drawSource = fallback.img;
    cleanup = fallback.cleanup;
  }

  try {
    const longSide = Math.max(width, height, 1);
    const scale = longSide > maxLongSide ? maxLongSide / longSide : 1;
    const outW = Math.max(1, Math.round(width * scale));
    const outH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { alpha: false })!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(drawSource, 0, 0, outW, outH);
    return canvas;
  } finally {
    cleanup();
  }
}

function loadViaHtmlImage(file: File): Promise<{ img: HTMLImageElement; cleanup: () => void }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, cleanup: () => URL.revokeObjectURL(url) });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('تعذر قراءة الصورة.'));
    };
    img.src = url;
  });
}

/**
 * Rotates a canvas 90 degrees clockwise.
 */
export function rotateCanvas90CW(source: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = source.height;
  out.height = source.width;
  const ctx = out.getContext('2d', { alpha: false })!;
  ctx.translate(out.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(source, 0, 0);
  return out;
}

/**
 * Pure pixel-stats evaluator (safe to unit-test without DOM) that checks whether an image
 * looks like an unscanned camera photo of paper vs an already-clean scan or digital screenshot.
 */
export function evaluateScanMetricsFromRgba(
  data: Uint8ClampedArray | number[],
  width: number,
  height: number,
): ScanDetectionResult {
  const grid = 4;
  const cellW = Math.max(1, Math.floor(width / grid));
  const cellH = Math.max(1, Math.floor(height / grid));

  const cellBgs: number[] = [];
  const cellSats: number[] = [];
  const gridBg: number[][] = [];

  for (let gy = 0; gy < grid; gy++) {
    gridBg[gy] = [];
    for (let gx = 0; gx < grid; gx++) {
      const startX = gx * cellW;
      const startY = gy * cellH;
      const endX = gx === grid - 1 ? width : (gx + 1) * cellW;
      const endY = gy === grid - 1 ? height : (gy + 1) * cellH;

      const lums: number[] = [];
      const sats: number[] = [];
      const step = Math.max(1, Math.floor(Math.min(endX - startX, endY - startY) / 18));

      for (let y = startY; y < endY; y += step) {
        for (let x = startX; x < endX; x += step) {
          const i = (y * width + x) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const mx = Math.max(r, g, b);
          const mn = Math.min(r, g, b);
          const sat = mx > 0 ? (mx - mn) / mx : 0;
          lums.push(lum);
          sats.push(sat);
        }
      }

      if (lums.length === 0) {
        gridBg[gy][gx] = 255;
        continue;
      }

      const sortedPairs = lums.map((lum, idx) => ({ lum, sat: sats[idx] })).sort((a, b) => a.lum - b.lum);
      const p88Idx = Math.min(sortedPairs.length - 1, Math.floor(sortedPairs.length * 0.88));
      const bgLum = sortedPairs[p88Idx].lum;
      const topStart = Math.floor(sortedPairs.length * 0.75);
      let satSum = 0;
      let satCount = 0;
      for (let k = topStart; k < sortedPairs.length; k++) {
        satSum += sortedPairs[k].sat;
        satCount++;
      }
      const bgSat = satCount > 0 ? satSum / satCount : 0;

      gridBg[gy][gx] = bgLum;
      cellBgs.push(bgLum);
      cellSats.push(bgSat);
    }
  }

  const bgMean = cellBgs.length > 0 ? cellBgs.reduce((a, b) => a + b, 0) / cellBgs.length : 255;
  const bgMin = cellBgs.length > 0 ? Math.min(...cellBgs) : 255;
  const bgMax = cellBgs.length > 0 ? Math.max(...cellBgs) : 255;
  const bgSpread = bgMax - bgMin;
  const bgSatMean = cellSats.length > 0 ? cellSats.reduce((a, b) => a + b, 0) / cellSats.length : 0;

  const centerBg = (gridBg[1][1] + gridBg[1][2] + gridBg[2][1] + gridBg[2][2]) / 4;
  const cornersMin = Math.min(
    gridBg[0][0],
    gridBg[0][grid - 1],
    gridBg[grid - 1][0],
    gridBg[grid - 1][grid - 1],
  );
  const cornerDrop = centerBg - cornersMin;

  const borderPadX = Math.max(2, Math.floor(width * 0.04));
  const borderPadY = Math.max(2, Math.floor(height * 0.04));
  const borderStep = Math.max(1, Math.floor(Math.min(width, height) / 80));
  let borderTotal = 0;
  let borderDark = 0;
  const darkThresh = Math.max(60, centerBg - 48);

  for (let y = 0; y < height; y += borderStep) {
    for (let x = 0; x < width; x += borderStep) {
      const onBorder =
        x < borderPadX || x >= width - borderPadX || y < borderPadY || y >= height - borderPadY;
      if (!onBorder) continue;
      const i = (y * width + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      borderTotal++;
      if (lum < darkThresh) borderDark++;
    }
  }
  const darkBorderRatio = borderTotal > 0 ? borderDark / borderTotal : 0;

  const metrics = {
    bgMean: Number(bgMean.toFixed(1)),
    bgSpread: Number(bgSpread.toFixed(1)),
    bgSatMean: Number(bgSatMean.toFixed(3)),
    cornerDrop: Number(cornerDrop.toFixed(1)),
    darkBorderRatio: Number(darkBorderRatio.toFixed(3)),
  };

  if (bgMean >= 234 && bgSpread <= 22 && bgSatMean <= 0.055 && darkBorderRatio < 0.25) {
    return { needsScan: false, reasons: [], score: 0, metrics };
  }

  let score = 0;
  const reasons: string[] = [];

  if (bgSpread >= 32) {
    score += 2;
    reasons.push('إضاءة غير متساوية أو ظلال');
  } else if (bgSpread >= 22) {
    score += 1;
    reasons.push('تفاوت بسيط في إضاءة الخلفية');
  }

  if (bgMean < 205) {
    score += 2;
    reasons.push('خلفية داكنة أو مائلة للرمادي');
  } else if (bgMean < 222) {
    score += 1;
    reasons.push('خلفية الورقة غير ناصعة');
  }

  if (bgSatMean >= 0.11) {
    score += 2;
    reasons.push('لون ورقة أو إضاءة كاميرا بحاجة لمعادلة');
  } else if (bgSatMean >= 0.065) {
    score += 1;
    reasons.push('ميل لوني خفيف في الورقة');
  }

  if (cornerDrop >= 26 || darkBorderRatio >= 0.3) {
    score += 1;
    reasons.push('خلفية أو حواف داكنة حول الورقة');
  }

  return {
    needsScan: score >= 2,
    reasons,
    score,
    metrics,
  };
}

export function detectNeedsScanEnhancement(canvas: HTMLCanvasElement): ScanDetectionResult {
  const maxSide = 320;
  const longSide = Math.max(canvas.width, canvas.height, 1);
  const scale = longSide > maxSide ? maxSide / longSide : 1;
  const w = Math.max(16, Math.round(canvas.width * scale));
  const h = Math.max(16, Math.round(canvas.height * scale));

  const probe = document.createElement('canvas');
  probe.width = w;
  probe.height = h;
  const ctx = probe.getContext('2d', { alpha: false })!;
  ctx.drawImage(canvas, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  return evaluateScanMetricsFromRgba(imgData.data, w, h);
}

// ---------- Fast Document Quad Detection (pure RGBA, works on white OR colored paper!) ----------

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

interface Pt {
  x: number;
  y: number;
}

function convexHull(pts: Pt[]): Pt[] {
  if (pts.length <= 3) return pts;
  const sorted = pts.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function quadArea(q: Pt[]): number {
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

/** Fits ax + by + c = 0 (normalized a²+b²=1) via PCA / second moments with optional outlier trim */
function fitLine(pts: Pt[]): { a: number; b: number; c: number } | null {
  if (pts.length < 2) return null;
  const fitOnce = (group: Pt[]) => {
    let mx = 0;
    let my = 0;
    for (const p of group) {
      mx += p.x;
      my += p.y;
    }
    mx /= group.length;
    my /= group.length;

    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (const p of group) {
      const dx = p.x - mx;
      const dy = p.y - my;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    // Normal vector is eigenvector for smallest eigenvalue of covariance matrix
    const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const a = -Math.sin(theta);
    const b = Math.cos(theta);
    const c = -(a * mx + b * my);
    return { a, b, c };
  };

  const first = fitOnce(pts);
  if (pts.length < 6) return first;

  const dists = pts.map((p) => Math.abs(first.a * p.x + first.b * p.y + first.c));
  const med = median(dists);
  const thresh = Math.max(2.5, med * 2.5);
  const inliers = pts.filter((_, i) => dists[i] <= thresh);
  return inliers.length >= 3 ? fitOnce(inliers) : first;
}

function intersectLines(
  l1: { a: number; b: number; c: number },
  l2: { a: number; b: number; c: number },
): Pt | null {
  const det = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(det) < 1e-6) return null;
  return {
    x: (l1.b * l2.c - l2.b * l1.c) / det,
    y: (l2.a * l1.c - l1.a * l2.c) / det,
  };
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function orderQuadCW(pts: Pt[]): [Pt, Pt, Pt, Pt] {
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  const sorted = pts.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // Rotate so top-left (min x + y) is first
  let tlIdx = 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const score = sorted[i].x + sorted[i].y;
    if (score < best) {
      best = score;
      tlIdx = i;
    }
  }
  return [
    sorted[tlIdx],
    sorted[(tlIdx + 1) % 4],
    sorted[(tlIdx + 2) % 4],
    sorted[(tlIdx + 3) % 4],
  ];
}

/**
 * Pure RGBA document quad detector (works reliably for white AND colored yellow/pink/green receipts
 * resting on dark or patterned tables/blankets).
 */
export function detectDocumentCornersFromRgba(
  data: Uint8ClampedArray | number[],
  width: number,
  height: number,
): DetectedPaperResult {
  // 1. Sample interior center box to learn the true paper base RGB
  const cx0 = Math.floor(width * 0.3);
  const cx1 = Math.floor(width * 0.7);
  const cy0 = Math.floor(height * 0.28);
  const cy1 = Math.floor(height * 0.72);

  const centerSamples: Array<{ lum: number; r: number; g: number; b: number }> = [];
  for (let y = cy0; y < cy1; y += 2) {
    for (let x = cx0; x < cx1; x += 2) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      centerSamples.push({ lum: 0.299 * r + 0.587 * g + 0.114 * b, r, g, b });
    }
  }
  centerSamples.sort((a, b) => a.lum - b.lum);
  const pStart = Math.floor(centerSamples.length * 0.65);
  const pEnd = Math.max(pStart + 1, Math.floor(centerSamples.length * 0.94));
  const brightSlice = centerSamples.slice(pStart, pEnd);
  const refR = median(brightSlice.map((s) => s.r));
  const refG = median(brightSlice.map((s) => s.g));
  const refB = median(brightSlice.map((s) => s.b));
  const refLum = Math.max(40, 0.299 * refR + 0.587 * refG + 0.114 * refB);
  const refChroma = Math.max(refR, refG, refB) - Math.min(refR, refG, refB);
  const isColoredPaper = refChroma >= 22;

  // Normalized chromaticity of the paper (shadow-invariant!)
  const refSum = Math.max(1, refR + refG + refB);
  const refRN = refR / refSum;
  const refGN = refG / refSum;
  const refBN = refB / refSum;

  // 2. Classify pixels that belong to the paper (handling shadows across colored paper!)
  const size = width * height;
  const isPaper = new Uint8Array(size);
  for (let idx = 0; idx < size; idx++) {
    const i = idx * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const sum = Math.max(1, r + g + b);
    const rn = r / sum;
    const gn = g / sum;
    const bn = b / sum;
    const chromaDist = Math.abs(rn - refRN) + Math.abs(gn - refGN) + Math.abs(bn - refBN);
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);

    if (isColoredPaper) {
      // Colored receipt (e.g. yellow/pink/green): match paper hue tightly even in shadows,
      // which cleanly separates yellow paper from gray/white striped blankets!
      if (lum >= refLum * 0.42 && chromaDist <= 0.115 && chroma >= Math.max(12, refChroma * 0.3)) {
        isPaper[idx] = 1;
      }
    } else {
      // Neutral/white paper: match bright low-chroma sheet vs darker desk/table
      if (lum >= refLum * 0.62 && chromaDist <= 0.085 && chroma <= Math.max(30, refChroma + 20)) {
        isPaper[idx] = 1;
      }
    }
  }

  // 3. Connected-component flood fill starting from ALL paper pixels inside the center box
  //    (so white blanket patches disconnected from the sheet are strictly ignored!)
  const visited = new Uint8Array(size);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;

  for (let y = Math.floor(height * 0.34); y < Math.floor(height * 0.66); y++) {
    for (let x = Math.floor(width * 0.34); x < Math.floor(width * 0.66); x++) {
      const idx = y * width + x;
      if (isPaper[idx] && !visited[idx]) {
        visited[idx] = 1;
        queue[tail++] = idx;
      }
    }
  }

  const dirs = [-1, 1, -width, width];
  let componentCount = 0;
  while (head < tail) {
    const cur = queue[head++];
    componentCount++;
    const x = cur % width;
    for (let d = 0; d < 4; d++) {
      if (d === 0 && x === 0) continue;
      if (d === 1 && x === width - 1) continue;
      const nxt = cur + dirs[d];
      if (nxt >= 0 && nxt < size && isPaper[nxt] && !visited[nxt]) {
        visited[nxt] = 1;
        queue[tail++] = nxt;
      }
    }
  }

  const areaFrac = componentCount / Math.max(1, size);
  if (areaFrac < 0.16) {
    return {
      corners: FULL_IMAGE_QUAD,
      foundQuad: false,
      paperRgb: [Math.round(refR), Math.round(refG), Math.round(refB)],
    };
  }

  // 4. Extract outer boundary points of the connected paper sheet
  const boundary: Pt[] = [];
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      if (!visited[idx]) continue;
      const isEdge =
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        !visited[idx - 1] ||
        !visited[idx + 1] ||
        !visited[idx - width] ||
        !visited[idx + width];
      if (isEdge) {
        boundary.push({ x, y });
      }
    }
  }

  const hull = convexHull(boundary);
  if (hull.length < 4) {
    return {
      corners: FULL_IMAGE_QUAD,
      foundQuad: false,
      paperRgb: [Math.round(refR), Math.round(refG), Math.round(refB)],
    };
  }

  // 5. Initial extremal 4 corners from convex hull, then refine with robust edge-line fitting
  let tl = hull[0];
  let tr = hull[0];
  let br = hull[0];
  let bl = hull[0];
  for (const p of hull) {
    if (p.x + p.y < tl.x + tl.y) tl = p;
    if (p.x - p.y > tr.x - tr.y) tr = p;
    if (p.x + p.y > br.x + br.y) br = p;
    if (p.x - p.y < bl.x - bl.y) bl = p;
  }

  const initial: Pt[] = [tl, tr, br, bl];
  const sideBuckets: [Pt[], Pt[], Pt[], Pt[]] = [[], [], [], []];
  for (const p of hull) {
    let bestSide = 0;
    let bestD = Infinity;
    for (let s = 0; s < 4; s++) {
      const d = distToSegment(p, initial[s], initial[(s + 1) % 4]);
      if (d < bestD) {
        bestD = d;
        bestSide = s;
      }
    }
    sideBuckets[bestSide].push(p);
  }

  const lines = sideBuckets.map((bucket, s) => {
    // Only keep edge points away from extreme corners so rounded corners don't skew the fitted line
    const filtered = bucket.filter((p) => {
      const a = initial[s];
      const b = initial[(s + 1) % 4];
      const len = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
      return Math.hypot(p.x - a.x, p.y - a.y) > len * 0.08 && Math.hypot(p.x - b.x, p.y - b.y) > len * 0.08;
    });
    return fitLine(filtered.length >= 3 ? filtered : bucket);
  });

  let finalPts: Pt[] = initial;
  if (lines[0] && lines[1] && lines[2] && lines[3]) {
    const iTL = intersectLines(lines[3], lines[0]);
    const iTR = intersectLines(lines[0], lines[1]);
    const iBR = intersectLines(lines[1], lines[2]);
    const iBL = intersectLines(lines[2], lines[3]);
    if (iTL && iTR && iBR && iBL) {
      const pad = Math.max(width, height) * 0.08;
      const inRange = (p: Pt) => p.x >= -pad && p.x <= width + pad && p.y >= -pad && p.y <= height + pad;
      if (inRange(iTL) && inRange(iTR) && inRange(iBR) && inRange(iBL)) {
        finalPts = [iTL, iTR, iBR, iBL];
      }
    }
  }

  const ordered = orderQuadCW(finalPts);
  const clamped: DocumentQuad = [
    { x: clamp(ordered[0].x / width, 0, 1), y: clamp(ordered[0].y / height, 0, 1) },
    { x: clamp(ordered[1].x / width, 0, 1), y: clamp(ordered[1].y / height, 0, 1) },
    { x: clamp(ordered[2].x / width, 0, 1), y: clamp(ordered[2].y / height, 0, 1) },
    { x: clamp(ordered[3].x / width, 0, 1), y: clamp(ordered[3].y / height, 0, 1) },
  ];

  const qAreaNorm = quadArea(clamped);
  const isWholeFrame =
    clamped[0].x < 0.025 &&
    clamped[0].y < 0.025 &&
    clamped[1].x > 0.975 &&
    clamped[1].y < 0.025 &&
    clamped[2].x > 0.975 &&
    clamped[2].y > 0.975 &&
    clamped[3].x < 0.025 &&
    clamped[3].y > 0.975;

  if (qAreaNorm < 0.18 || qAreaNorm > 0.99 || isWholeFrame) {
    return {
      corners: FULL_IMAGE_QUAD,
      foundQuad: false,
      paperRgb: [Math.round(refR), Math.round(refG), Math.round(refB)],
    };
  }

  return {
    corners: clamped,
    foundQuad: true,
    paperRgb: [Math.round(refR), Math.round(refG), Math.round(refB)],
  };
}

export function detectDocumentCorners(canvas: HTMLCanvasElement): DetectedPaperResult {
  const maxSide = 220;
  const longSide = Math.max(canvas.width, canvas.height, 1);
  const scale = longSide > maxSide ? maxSide / longSide : 1;
  const w = Math.max(24, Math.round(canvas.width * scale));
  const h = Math.max(24, Math.round(canvas.height * scale));

  const probe = document.createElement('canvas');
  probe.width = w;
  probe.height = h;
  const ctx = probe.getContext('2d', { alpha: false })!;
  ctx.drawImage(canvas, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  return detectDocumentCornersFromRgba(imgData.data, w, h);
}

// ---------- Exact Projective Homography Perspective Warp ----------

function solveLinear8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) return null;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

/** Computes homography mapping dst (u,v) -> src (x,y) */
function computeHomography(dst: [Pt, Pt, Pt, Pt], src: [Pt, Pt, Pt, Pt]): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const u = dst[i].x;
    const v = dst[i].y;
    const x = src[i].x;
    const y = src[i].y;
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }
  const h = solveLinear8(A, b);
  return h ? [...h, 1] : null;
}

/**
 * Perspective-warps a user-selected or auto-detected 4-corner quad into a perfectly flat,
 * straight rectangle with smooth bilinear resampling.
 */
export function perspectiveWarpCanvas(
  source: HTMLCanvasElement,
  quad: DocumentQuad,
  maxLongSide?: number,
): HTMLCanvasElement {
  const isFull =
    quad[0].x <= 0.002 &&
    quad[0].y <= 0.002 &&
    quad[1].x >= 0.998 &&
    quad[1].y <= 0.002 &&
    quad[2].x >= 0.998 &&
    quad[2].y >= 0.998 &&
    quad[3].x <= 0.002 &&
    quad[3].y >= 0.998;

  if (isFull) {
    let w = source.width;
    let h = source.height;
    if (maxLongSide && Math.max(w, h) > maxLongSide) {
      const s = maxLongSide / Math.max(w, h);
      w = Math.max(1, Math.round(w * s));
      h = Math.max(1, Math.round(h * s));
    }
    const copy = document.createElement('canvas');
    copy.width = w;
    copy.height = h;
    const ctx = copy.getContext('2d', { alpha: false })!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);
    return copy;
  }

  const sw = source.width;
  const sh = source.height;
  const srcPts: [Pt, Pt, Pt, Pt] = [
    { x: quad[0].x * (sw - 1), y: quad[0].y * (sh - 1) },
    { x: quad[1].x * (sw - 1), y: quad[1].y * (sh - 1) },
    { x: quad[2].x * (sw - 1), y: quad[2].y * (sh - 1) },
    { x: quad[3].x * (sw - 1), y: quad[3].y * (sh - 1) },
  ];

  const topW = Math.hypot(srcPts[1].x - srcPts[0].x, srcPts[1].y - srcPts[0].y);
  const botW = Math.hypot(srcPts[2].x - srcPts[3].x, srcPts[2].y - srcPts[3].y);
  const leftH = Math.hypot(srcPts[3].x - srcPts[0].x, srcPts[3].y - srcPts[0].y);
  const rightH = Math.hypot(srcPts[2].x - srcPts[1].x, srcPts[2].y - srcPts[1].y);

  let outW = Math.max(64, Math.round(Math.max(topW, botW)));
  let outH = Math.max(64, Math.round(Math.max(leftH, rightH)));
  if (maxLongSide && Math.max(outW, outH) > maxLongSide) {
    const s = maxLongSide / Math.max(outW, outH);
    outW = Math.max(64, Math.round(outW * s));
    outH = Math.max(64, Math.round(outH * s));
  }

  const dstPts: [Pt, Pt, Pt, Pt] = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const H = computeHomography(dstPts, srcPts);
  if (!H) {
    return source;
  }

  const sctx = source.getContext('2d', { alpha: false })!;
  const srcData = sctx.getImageData(0, 0, sw, sh).data;

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const octx = out.getContext('2d', { alpha: false })!;
  const outImg = octx.createImageData(outW, outH);
  const dstData = outImg.data;

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = h6 * x + h7 * y + h8;
      const sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;

      const dIdx = (y * outW + x) * 4;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);

      if (x0 < 0 || y0 < 0 || x0 >= sw - 1 || y0 >= sh - 1) {
        const cx = clamp(Math.round(sx), 0, sw - 1);
        const cy = clamp(Math.round(sy), 0, sh - 1);
        const si = (cy * sw + cx) * 4;
        dstData[dIdx] = srcData[si];
        dstData[dIdx + 1] = srcData[si + 1];
        dstData[dIdx + 2] = srcData[si + 2];
        dstData[dIdx + 3] = 255;
        continue;
      }

      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * sw + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + sw * 4;
      const i11 = i01 + 4;

      dstData[dIdx] = Math.round(
        srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11,
      );
      dstData[dIdx + 1] = Math.round(
        srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11,
      );
      dstData[dIdx + 2] = Math.round(
        srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11,
      );
      dstData[dIdx + 3] = 255;
    }
  }

  octx.putImageData(outImg, 0, 0);
  return out;
}

// ---------- Flatbed Color-Preserving Illumination Flattening ----------

interface PaperIlluminationGrid {
  illR: Uint8ClampedArray;
  illG: Uint8ClampedArray;
  illB: Uint8ClampedArray;
  paperRgb: [number, number, number];
}

function buildPaperIlluminationMap(
  srcData: Uint8ClampedArray | number[],
  width: number,
  height: number,
): PaperIlluminationGrid {
  const longSide = Math.max(width, height);
  const cellSize = Math.max(18, Math.round(longSide / 24));
  const gxCount = Math.max(2, Math.ceil(width / cellSize));
  const gyCount = Math.max(2, Math.ceil(height / cellSize));

  const rawR = new Float32Array(gxCount * gyCount);
  const rawG = new Float32Array(gxCount * gyCount);
  const rawB = new Float32Array(gxCount * gyCount);
  const allR: number[] = [];
  const allG: number[] = [];
  const allB: number[] = [];

  for (let gy = 0; gy < gyCount; gy++) {
    const sy = gy * cellSize;
    const ey = Math.min(height, sy + cellSize);
    for (let gx = 0; gx < gxCount; gx++) {
      const sx = gx * cellSize;
      const ex = Math.min(width, sx + cellSize);
      const samples: Array<{ lum: number; r: number; g: number; b: number }> = [];
      const step = Math.max(1, Math.floor(cellSize / 9));
      for (let y = sy; y < ey; y += step) {
        for (let x = sx; x < ex; x += step) {
          const i = (y * width + x) * 4;
          const r = srcData[i];
          const g = srcData[i + 1];
          const b = srcData[i + 2];
          samples.push({ lum: 0.299 * r + 0.587 * g + 0.114 * b, r, g, b });
        }
      }
      const idx = gy * gxCount + gx;
      if (samples.length === 0) {
        rawR[idx] = 255;
        rawG[idx] = 255;
        rawB[idx] = 255;
        continue;
      }
      samples.sort((a, b) => a.lum - b.lum);
      const start = Math.floor(samples.length * 0.78);
      const end = Math.max(start + 1, Math.floor(samples.length * 0.94));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let cnt = 0;
      for (let k = start; k < end; k++) {
        sr += samples[k].r;
        sg += samples[k].g;
        sb += samples[k].b;
        cnt++;
      }
      rawR[idx] = sr / cnt;
      rawG[idx] = sg / cnt;
      rawB[idx] = sb / cnt;

      // Collect interior cells for clean global reference paper tone
      const isInterior =
        gx >= 1 && gx < gxCount - 1 && gy >= 1 && gy < gyCount - 1;
      if (isInterior || (gxCount <= 2 || gyCount <= 2)) {
        allR.push(rawR[idx]);
        allG.push(rawG[idx]);
        allB.push(rawB[idx]);
      }
    }
  }

  let curR = rawR;
  let curG = rawG;
  let curB = rawB;
  for (let pass = 0; pass < 2; pass++) {
    const nextR = new Float32Array(gxCount * gyCount);
    const nextG = new Float32Array(gxCount * gyCount);
    const nextB = new Float32Array(gxCount * gyCount);
    for (let gy = 0; gy < gyCount; gy++) {
      for (let gx = 0; gx < gxCount; gx++) {
        let wr = 0;
        let wg = 0;
        let wb = 0;
        let wSum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = gy + dy;
          if (ny < 0 || ny >= gyCount) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = gx + dx;
            if (nx < 0 || nx >= gxCount) continue;
            const weight = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            const nIdx = ny * gxCount + nx;
            wr += curR[nIdx] * weight;
            wg += curG[nIdx] * weight;
            wb += curB[nIdx] * weight;
            wSum += weight;
          }
        }
        const idx = gy * gxCount + gx;
        nextR[idx] = wr / wSum;
        nextG[idx] = wg / wSum;
        nextB[idx] = wb / wSum;
      }
    }
    curR = nextR;
    curG = nextG;
    curB = nextB;
  }

  const tiny = document.createElement('canvas');
  tiny.width = gxCount;
  tiny.height = gyCount;
  const tctx = tiny.getContext('2d', { alpha: false })!;
  const tImg = tctx.createImageData(gxCount, gyCount);
  for (let i = 0; i < gxCount * gyCount; i++) {
    tImg.data[i * 4] = clampByte(Math.round(curR[i]));
    tImg.data[i * 4 + 1] = clampByte(Math.round(curG[i]));
    tImg.data[i * 4 + 2] = clampByte(Math.round(curB[i]));
    tImg.data[i * 4 + 3] = 255;
  }
  tctx.putImageData(tImg, 0, 0);

  const fullIll = document.createElement('canvas');
  fullIll.width = width;
  fullIll.height = height;
  const fctx = fullIll.getContext('2d', { alpha: false })!;
  fctx.imageSmoothingEnabled = true;
  fctx.imageSmoothingQuality = 'high';
  fctx.drawImage(tiny, 0, 0, width, height);
  const illImg = fctx.getImageData(0, 0, width, height).data;

  const illR = new Uint8ClampedArray(width * height);
  const illG = new Uint8ClampedArray(width * height);
  const illB = new Uint8ClampedArray(width * height);
  for (let i = 0; i < width * height; i++) {
    illR[i] = illImg[i * 4];
    illG[i] = illImg[i * 4 + 1];
    illB[i] = illImg[i * 4 + 2];
  }

  const refR = clampByte(Math.round(median(allR.length > 0 ? allR : Array.from(rawR))));
  const refG = clampByte(Math.round(median(allG.length > 0 ? allG : Array.from(rawG))));
  const refB = clampByte(Math.round(median(allB.length > 0 ? allB : Array.from(rawB))));

  return { illR, illG, illB, paperRgb: [refR, refG, refB] };
}

/**
 * Pure pixel enhancer kernel (safe to unit-test without DOM!) that produces flatbed-quality output:
 * - 'color-original': preserves true paper color (e.g. yellow receipt stays evenly yellow!) + vivid deep stamps/signatures!
 * - 'color-white': whitens the paper cleanly to pure #FFFFFF while KEEPING and deepening colored stamps/signatures!
 * - 'bw': sharp high-contrast black & white printed look.
 */
export function enhancePixelsFlatbed(
  data: Uint8ClampedArray | number[],
  illR: Uint8ClampedArray | number[],
  illG: Uint8ClampedArray | number[],
  illB: Uint8ClampedArray | number[],
  paperRgb: [number, number, number],
  mode: ScanEnhanceMode,
): void {
  const [pR, pG, pB] = paperRgb;
  const pLum = Math.max(40, 0.299 * pR + 0.587 * pG + 0.114 * pB);

  // Target bright, clean, flat paper tone (preserving EXACT hue/saturation of colored paper!)
  const maxChan = Math.max(1, pR, pG, pB);
  const targetMax = clamp(Math.max(maxChan, 232), 224, 244);
  const paperLift = targetMax / maxChan;
  const tPaperR = clampByte(pR * paperLift);
  const tPaperG = clampByte(pG * paperLift);
  const tPaperB = clampByte(pB * paperLift);
  const tPaperLum = Math.max(60, 0.299 * tPaperR + 0.587 * tPaperG + 0.114 * tPaperB);

  const count = illR.length;
  for (let p = 0; p < count; p++) {
    const i = p * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    const br = Math.max(45, illR[p]);
    const bg = Math.max(45, illG[p]);
    const bb = Math.max(45, illB[p]);
    const bLum = Math.max(45, 0.299 * br + 0.587 * bg + 0.114 * bb);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    const rel = lum / bLum; // ~1.0 for paper, <0.85 for dark ink

    // Shadow-invariant chromaticity distance from local paper (detects blue stamps on yellow paper instantly!)
    const pSum = Math.max(1, br + bg + bb);
    const cSum = Math.max(1, r + g + b);
    const hueDist =
      Math.abs(r / cSum - br / pSum) +
      Math.abs(g / cSum - bg / pSum) +
      Math.abs(b / cSum - bb / pSum);

    if (mode === 'bw') {
      // Combine luminance ratio with hue difference so blue/red stamps remain crisp in B&W too
      const effRel = rel - hueDist * 0.65;
      const v = clampByte(Math.round(((effRel - 0.56) / (0.88 - 0.56)) * 255));
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      continue;
    }

    // Determine how strongly this pixel is ink/stamp vs paper background
    const darkInk = 1 - smoothstep(0.68, 0.92, rel);
    const coloredInk = smoothstep(0.055, 0.16, hueDist);
    const inkWeight = clamp(Math.max(darkInk, coloredInk), 0, 1);

    if (mode === 'color-original') {
      // Flat uniform scalar gain preserves exact R:G:B hue of yellow paper AND blue/red stamps!
      const lGain = tPaperLum / bLum;
      let ir = r * lGain;
      let ig = g * lGain;
      let ib = b * lGain;

      // Deepen black/dark ink sharply and boost colored stamp ink vividly
      const inkLum = 0.299 * ir + 0.587 * ig + 0.114 * ib;
      const normInk = clamp(inkLum / tPaperLum, 0, 1);
      // Slight gamma deepening makes faint pen lines & stamps crisp like flatbed print
      const deepened = Math.pow(normInk, 1.32) * tPaperLum;
      const dScale = inkLum > 1 ? deepened / inkLum : 1;
      ir *= dScale;
      ig *= dScale;
      ib *= dScale;

      if (coloredInk > 0.05) {
        const m = 0.299 * ir + 0.587 * ig + 0.114 * ib;
        const satBoost = 1 + coloredInk * 0.55;
        ir = m + (ir - m) * satBoost;
        ig = m + (ig - m) * satBoost;
        ib = m + (ib - m) * satBoost;
      }

      // Flatten uneven paper shadows smoothly toward the sheet's true flat printed paper tone
      const outR = tPaperR * (1 - inkWeight) + ir * inkWeight;
      const outG = tPaperG * (1 - inkWeight) + ig * inkWeight;
      const outB = tPaperB * (1 - inkWeight) + ib * inkWeight;

      data[i] = clampByte(Math.round(outR));
      data[i + 1] = clampByte(Math.round(outG));
      data[i + 2] = clampByte(Math.round(outB));
    } else {
      // 'color-white': clean pure #FFFFFF paper while keeping & deepening colored stamps/signatures!
      // White-balance ink relative to paper ONLY weakly on colored ink so blue stamps stay true rich blue (not washed-out cyan)
      const relR = clamp((r / br) * 255, 0, 255);
      const relG = clamp((g / bg) * 255, 0, 255);
      const relB = clamp((b / bb) * 255, 0, 255);

      const rawLift = 240 / bLum;
      const rawR = clamp(r * rawLift, 0, 255);
      const rawG = clamp(g * rawLift, 0, 255);
      const rawB = clamp(b * rawLift, 0, 255);

      // Blend white-balanced color (kills yellow cast on gray/black text) with raw hue (keeps blue stamp royal blue!)
      const mixRaw = coloredInk * 0.72;
      let ir = relR * (1 - mixRaw) + rawR * mixRaw;
      let ig = relG * (1 - mixRaw) + rawG * mixRaw;
      let ib = relB * (1 - mixRaw) + rawB * mixRaw;

      // Deepen ink strokes sharply and boost stamp saturation so signatures look crisp & inked
      const inkLum = 0.299 * ir + 0.587 * ig + 0.114 * ib;
      const norm = clamp(inkLum / 245, 0, 1);
      const deepened = Math.pow(norm, 1.45) * 245;
      const dScale = inkLum > 1 ? deepened / inkLum : 1;
      ir *= dScale;
      ig *= dScale;
      ib *= dScale;

      if (coloredInk > 0.05) {
        const m = 0.299 * ir + 0.587 * ig + 0.114 * ib;
        const satBoost = 1 + coloredInk * 0.65;
        ir = m + (ir - m) * satBoost;
        ig = m + (ig - m) * satBoost;
        ib = m + (ib - m) * satBoost;
      }

      // Snap paper background cleanly to pure printed white #FFFFFF
      const paperMix = 1 - inkWeight;
      const outR = 255 * paperMix + ir * inkWeight;
      const outG = 255 * paperMix + ig * inkWeight;
      const outB = 255 * paperMix + ib * inkWeight;

      data[i] = clampByte(Math.round(outR));
      data[i + 1] = clampByte(Math.round(outG));
      data[i + 2] = clampByte(Math.round(outB));
    }
  }
}

/**
 * Full flatbed scanner pipeline: perspective-crops/straightens the 4 corners, removes background
 * table/blanket, flattens shadows, and enhances ink & stamps sharply.
 */
export function enhanceAsCleanScan(
  source: HTMLCanvasElement,
  mode: ScanEnhanceMode,
  corners: DocumentQuad = FULL_IMAGE_QUAD,
  maxLongSide?: number,
): HTMLCanvasElement {
  const warped = perspectiveWarpCanvas(source, corners, maxLongSide);
  const w = warped.width;
  const h = warped.height;
  const ctx = warped.getContext('2d', { alpha: false })!;
  const imgData = ctx.getImageData(0, 0, w, h);
  const { illR, illG, illB, paperRgb } = buildPaperIlluminationMap(imgData.data, w, h);
  enhancePixelsFlatbed(imgData.data, illR, illG, illB, paperRgb, mode);
  ctx.putImageData(imgData, 0, 0);
  return warped;
}

/**
 * Converts a canvas into a clean, single-page PDF File using pdf-lib so it loads directly
 * into the existing ClarityPDF editing pipeline with zero backend changes.
 */
export async function canvasToPdfFile(
  canvas: HTMLCanvasElement,
  originalFileName: string,
  quality = 0.92,
): Promise<File> {
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const jpgBytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    jpgBytes[i] = binary.charCodeAt(i);
  }

  const pdfDoc = await PDFDocument.create();
  const embedded = await pdfDoc.embedJpg(jpgBytes);

  const longSidePt = 842;
  const imgLongSide = Math.max(canvas.width, canvas.height, 1);
  const scale = longSidePt / imgLongSide;
  const pageW = Math.max(100, Number((canvas.width * scale).toFixed(2)));
  const pageH = Math.max(100, Number((canvas.height * scale).toFixed(2)));

  const page = pdfDoc.addPage([pageW, pageH]);
  page.drawImage(embedded, {
    x: 0,
    y: 0,
    width: pageW,
    height: pageH,
  });

  const pdfBytes = await pdfDoc.save();
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);

  const baseName = originalFileName.replace(/\.(jpe?g|png|webp|pdf)$/i, '') || 'document';
  return new File([copy], `${baseName}.pdf`, { type: 'application/pdf' });
}
