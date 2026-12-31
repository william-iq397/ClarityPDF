import type { TextBlock } from '../types/pdf';

export interface ConnectedGlyphComponent {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  w: number;
  h: number;
  area: number;
  /** Local binary bitmap inside [minX..maxX, minY..maxY], length = w * h */
  bitmap: Uint8Array;
  /** Local normalized grayscale ink strength [0..1] inside [minX..maxX, minY..maxY], length = w * h */
  ink: Float32Array;
}

export type NumericScriptMode = 'auto' | 'arabic-indic' | 'western';

export interface NumericRecognitionResult {
  text: string;
  confidence: number;
  componentCount: number;
  isNonCursiveNumeric: boolean;
  usedArabicIndic: boolean;
  /** Positive margin when chosen script strongly beat the alternative script */
  scriptMargin: number;
}

const ARABIC_INDIC_MAP: Record<string, string> = {
  '0': '٠',
  '1': '١',
  '2': '٢',
  '3': '٣',
  '4': '٤',
  '5': '٥',
  '6': '٦',
  '7': '٧',
  '8': '٨',
  '9': '٩',
};

const WESTERN_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

const PERSIAN_TO_ARABIC_INDIC_MAP: Record<string, string> = {
  '۰': '٠',
  '۱': '١',
  '۲': '٢',
  '۳': '٣',
  '۴': '٤',
  '۵': '٥',
  '۶': '٦',
  '۷': '٧',
  '۸': '٨',
  '۹': '٩',
};

const TEMPLATE_W = 16;
const TEMPLATE_H = 22;
const ALL_CANDIDATE_CHARS = [
  '٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
  '/', '-', ':', '.', ',',
] as const;

const ARABIC_DIGITS_SET = new Set(['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩']);
const WESTERN_DIGITS_SET = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);

interface GlyphTemplate {
  char: string;
  vec: Float32Array;
  aspect: number;
  holes: number;
}

let cachedTemplates: GlyphTemplate[] | null = null;
let cachedTemplatesFontSig = '';

/**
 * Computes an aspect-preserving centered 16x22 zero-mean unit-norm feature vector
 * from a grayscale ink bitmap [0..1] (0 = background, 1 = ink).
 */
function inkToCenteredFeatureVector(
  ink: Float32Array,
  w: number,
  h: number,
): Float32Array {
  const vec = new Float32Array(TEMPLATE_W * TEMPLATE_H);
  const padX = 1.2;
  const padY = 1.2;
  const availW = TEMPLATE_W - padX * 2;
  const availH = TEMPLATE_H - padY * 2;

  const scale = Math.min(availW / Math.max(1, w), availH / Math.max(1, h));
  const drawnW = w * scale;
  const drawnH = h * scale;
  const offX = (TEMPLATE_W - drawnW) / 2;
  const offY = (TEMPLATE_H - drawnH) / 2;

  let mean = 0;
  for (let ty = 0; ty < TEMPLATE_H; ty++) {
    const syF = (ty + 0.5 - offY) / scale - 0.5;
    for (let tx = 0; tx < TEMPLATE_W; tx++) {
      const sxF = (tx + 0.5 - offX) / scale - 0.5;
      let val = 0;
      if (sxF >= -0.5 && sxF <= w - 0.5 && syF >= -0.5 && syF <= h - 0.5) {
        const x0 = Math.max(0, Math.min(w - 1, Math.floor(sxF)));
        const x1 = Math.max(0, Math.min(w - 1, x0 + 1));
        const y0 = Math.max(0, Math.min(h - 1, Math.floor(syF)));
        const y1 = Math.max(0, Math.min(h - 1, y0 + 1));
        const fx = Math.max(0, Math.min(1, sxF - x0));
        const fy = Math.max(0, Math.min(1, syF - y0));
        const top = ink[y0 * w + x0] * (1 - fx) + ink[y0 * w + x1] * fx;
        const bot = ink[y1 * w + x0] * (1 - fx) + ink[y1 * w + x1] * fx;
        val = top * (1 - fy) + bot * fy;
      }
      vec[ty * TEMPLATE_W + tx] = val;
      mean += val;
    }
  }

  mean /= vec.length;
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    vec[i] -= mean;
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < vec.length; i++) {
    vec[i] /= norm;
  }
  return vec;
}

function dotVectors(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

/**
 * Counts enclosed white background holes inside a binary glyph bitmap using border flood-fill.
 */
function countEnclosedHoles(bitmap: Uint8Array, w: number, h: number): {
  holes: number;
  holeCenterY: number;
  holeCenterX: number;
  holeAreaRatio: number;
} {
  const pw = w + 2;
  const ph = h + 2;
  const padded = new Uint8Array(pw * ph);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      padded[(y + 1) * pw + (x + 1)] = bitmap[y * w + x];
    }
  }

  const vis = new Uint8Array(pw * ph);
  const stack = [0];
  vis[0] = 1;
  while (stack.length > 0) {
    const idx = stack.pop()!;
    const cx = idx % pw;
    const cy = Math.floor(idx / pw);
    if (cx > 0 && !vis[idx - 1] && padded[idx - 1] === 0) {
      vis[idx - 1] = 1;
      stack.push(idx - 1);
    }
    if (cx + 1 < pw && !vis[idx + 1] && padded[idx + 1] === 0) {
      vis[idx + 1] = 1;
      stack.push(idx + 1);
    }
    if (cy > 0 && !vis[idx - pw] && padded[idx - pw] === 0) {
      vis[idx - pw] = 1;
      stack.push(idx - pw);
    }
    if (cy + 1 < ph && !vis[idx + pw] && padded[idx + pw] === 0) {
      vis[idx + pw] = 1;
      stack.push(idx + pw);
    }
  }

  let holes = 0;
  let holePixels = 0;
  let holeYSum = 0;
  let holeXSum = 0;
  const minHolePixels = Math.max(2, Math.floor(w * h * 0.025));

  for (let y = 1; y < ph - 1; y++) {
    for (let x = 1; x < pw - 1; x++) {
      const idx = y * pw + x;
      if (padded[idx] !== 0 || vis[idx]) continue;
      const q = [idx];
      vis[idx] = 1;
      let size = 0;
      let ySum = 0;
      let xSum = 0;
      while (q.length > 0) {
        const cur = q.pop()!;
        size++;
        const cx = cur % pw;
        const cy = Math.floor(cur / pw);
        xSum += cx - 1;
        ySum += cy - 1;
        if (cx > 0 && !vis[cur - 1] && padded[cur - 1] === 0) {
          vis[cur - 1] = 1;
          q.push(cur - 1);
        }
        if (cx + 1 < pw && !vis[cur + 1] && padded[cur + 1] === 0) {
          vis[cur + 1] = 1;
          q.push(cur + 1);
        }
        if (cy > 0 && !vis[cur - pw] && padded[cur - pw] === 0) {
          vis[cur - pw] = 1;
          q.push(cur - pw);
        }
        if (cy + 1 < ph && !vis[cur + pw] && padded[cur + pw] === 0) {
          vis[cur + pw] = 1;
          q.push(cur + pw);
        }
      }
      if (size >= minHolePixels) {
        holes++;
        holePixels += size;
        holeYSum += ySum;
        holeXSum += xSum;
      }
    }
  }

  return {
    holes,
    holeCenterY: holePixels > 0 ? holeYSum / (holePixels * Math.max(1, h - 1)) : 0.5,
    holeCenterX: holePixels > 0 ? holeXSum / (holePixels * Math.max(1, w - 1)) : 0.5,
    holeAreaRatio: holePixels / Math.max(1, w * h),
  };
}

function getLoadedFontSignature(): string {
  if (typeof document === 'undefined' || !('fonts' in document)) return 'none';
  try {
    const loaded: string[] = [];
    document.fonts.forEach((f) => {
      if (f.status === 'loaded') loaded.push(`${f.family}:${f.weight}`);
    });
    return loaded.sort().join('|');
  } catch {
    return 'err';
  }
}

function buildBrowserTemplates(): GlyphTemplate[] {
  if (typeof document === 'undefined') return [];
  const fontSig = getLoadedFontSignature();
  if (cachedTemplates && cachedTemplatesFontSig === fontSig && cachedTemplates.length > 0) {
    return cachedTemplates;
  }

  const fonts = [
    '400 42px "Noto Naskh Arabic", "Amiri", "Traditional Arabic", serif',
    '600 42px "Noto Naskh Arabic", "Amiri", "Traditional Arabic", serif',
    '400 42px "Amiri", "Noto Naskh Arabic", serif',
    '700 42px "Amiri", "Noto Naskh Arabic", serif',
    '400 42px "Noto Sans Arabic", Tahoma, Arial, sans-serif',
    '600 42px "Noto Sans Arabic", Tahoma, Arial, sans-serif',
    '400 42px "Times New Roman", Georgia, serif',
    '700 42px "Times New Roman", Georgia, serif',
    '400 42px Arial, Helvetica, sans-serif',
    '700 42px Arial, Helvetica, sans-serif',
    '400 42px Tahoma, sans-serif',
  ];

  const templates: GlyphTemplate[] = [];
  const canvas = document.createElement('canvas');
  canvas.width = 76;
  canvas.height = 76;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  const seenVectors: string[] = [];

  for (const ch of ALL_CANDIDATE_CHARS) {
    for (const fontSpec of fonts) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 76, 76);
      ctx.font = fontSpec;
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ch, 38, 38);

      const data = ctx.getImageData(0, 0, 76, 76).data;
      let minX = 76;
      let maxX = -1;
      let minY = 76;
      let maxY = -1;
      for (let y = 0; y < 76; y++) {
        for (let x = 0; x < 76; x++) {
          const lum = data[(y * 76 + x) * 4];
          if (lum < 210) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX || maxY < minY) continue;

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const bmp = new Uint8Array(bw * bh);
      const ink = new Float32Array(bw * bh);
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const lum = data[(y * 76 + x) * 4];
          const idx = (y - minY) * bw + (x - minX);
          ink[idx] = Math.max(0, Math.min(1, (255 - lum) / 255));
          bmp[idx] = lum < 175 ? 1 : 0;
        }
      }
      const vec = inkToCenteredFeatureVector(ink, bw, bh);
      const sig = `${ch}:${bw}:${bh}:${vec[10].toFixed(2)},${vec[120].toFixed(2)},${vec[240].toFixed(2)}`;
      if (seenVectors.includes(sig)) continue;
      seenVectors.push(sig);
      const holeInfo = countEnclosedHoles(bmp, bw, bh);
      templates.push({
        char: ch,
        vec,
        aspect: bw / Math.max(1, bh),
        holes: holeInfo.holes,
      });
    }
  }

  cachedTemplates = templates;
  cachedTemplatesFontSig = fontSig;
  return templates;
}

/**
 * Normalizes tinted/shadowed receipt paper luminance smoothly to 255 white
 * using cell-based illumination division (preserves thin strokes & anti-aliased dots).
 */
export function normalizeLuminanceToWhite(
  lum: Float32Array,
  width: number,
  height: number,
): Float32Array {
  const out = new Float32Array(width * height);
  const cellSize = Math.max(20, Math.min(44, Math.round(Math.min(width, height) * 1.1)));
  const cols = Math.max(1, Math.ceil(width / cellSize));
  const rows = Math.max(1, Math.ceil(height / cellSize));
  const cellBg = new Float32Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellSize;
    const y1 = Math.min(height, y0 + cellSize);
    for (let c = 0; c < cols; c++) {
      const x0 = c * cellSize;
      const x1 = Math.min(width, x0 + cellSize);
      const samples: number[] = [];
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          samples.push(lum[y * width + x]);
        }
      }
      samples.sort((a, b) => a - b);
      const idx = Math.min(samples.length - 1, Math.floor(samples.length * 0.86));
      cellBg[r * cols + c] = samples.length > 0 ? Math.max(70, samples[idx]) : 255;
    }
  }

  // Smooth local background so small high-ink patches never drag down bg below paper level
  let globalSum = 0;
  for (let i = 0; i < cellBg.length; i++) globalSum += cellBg[i];
  const globalAvgBg = globalSum / Math.max(1, cellBg.length);

  for (let y = 0; y < height; y++) {
    const fy = Math.min(rows - 1, y / cellSize);
    const r0 = Math.floor(fy);
    const r1 = Math.min(rows - 1, r0 + 1);
    const ty = fy - r0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(cols - 1, x / cellSize);
      const c0 = Math.floor(fx);
      const c1 = Math.min(cols - 1, c0 + 1);
      const tx = fx - c0;

      const bgTop = cellBg[r0 * cols + c0] * (1 - tx) + cellBg[r0 * cols + c1] * tx;
      const bgBot = cellBg[r1 * cols + c0] * (1 - tx) + cellBg[r1 * cols + c1] * tx;
      const localBg = Math.max(globalAvgBg * 0.72, bgTop * (1 - ty) + bgBot * ty);
      const v = (lum[y * width + x] / Math.max(70, localBg)) * 255;
      out[y * width + x] = v >= 242 ? 255 : Math.max(0, Math.min(255, v));
    }
  }
  return out;
}

/**
 * Smooth bilinear upscale for small luminance buffers so 10-16px receipt text keeps
 * thin anti-aliased prongs (like ٣, ٤, ٧) connected during segmentation.
 */
function upscaleLuminanceBilinear(
  lum: Float32Array,
  width: number,
  height: number,
  scale: number,
): { lum: Float32Array; width: number; height: number } {
  if (scale <= 1.05) {
    return { lum, width, height };
  }
  const nw = Math.max(width, Math.round(width * scale));
  const nh = Math.max(height, Math.round(height * scale));
  const out = new Float32Array(nw * nh);

  for (let y = 0; y < nh; y++) {
    const sy = ((y + 0.5) / nh) * height - 0.5;
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));

    for (let x = 0; x < nw; x++) {
      const sx = ((x + 0.5) / nw) * width - 0.5;
      const x0 = Math.max(0, Math.min(width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));

      const top = lum[y0 * width + x0] * (1 - fx) + lum[y0 * width + x1] * fx;
      const bot = lum[y1 * width + x0] * (1 - fx) + lum[y1 * width + x1] * fx;
      out[y * nw + x] = top * (1 - fy) + bot * fy;
    }
  }
  return { lum: out, width: nw, height: nh };
}

/**
 * Computes Otsu's optimal global threshold on a normalized [0..255] luminance array.
 */
function computeOtsuThreshold(lum: Float32Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < lum.length; i++) {
    hist[Math.max(0, Math.min(255, Math.round(lum[i])))]++;
  }
  const total = lum.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];

  let sumB = 0;
  let wB = 0;
  let maxVar = 0;
  let threshold = 165;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }
  return threshold;
}

function extractMaskAndInk(
  normLum: Float32Array,
  width: number,
  height: number,
): { mask: Uint8Array; inkField: Float32Array } {
  const n = width * height;
  let minV = 255;
  let maxV = 0;
  for (let i = 0; i < n; i++) {
    const v = normLum[i];
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const contrast = maxV - minV;
  const inkField = new Float32Array(n);
  const mask = new Uint8Array(n);
  if (contrast < 28) {
    return { mask, inkField };
  }

  const otsu = computeOtsuThreshold(normLum);
  // Nudge slightly brighter than pure Otsu so thin anti-aliased prongs on ٣, ٤, ٧ stay connected
  const thr = Math.min(212, Math.max(110, otsu + 18));

  for (let i = 0; i < n; i++) {
    const v = normLum[i];
    inkField[i] = Math.max(0, Math.min(1, (245 - v) / Math.max(40, 245 - minV)));
    mask[i] = v < thr ? 1 : 0;
  }
  return { mask, inkField };
}

export function extractConnectedComponents(
  mask: Uint8Array,
  width: number,
  height: number,
  inkField?: Float32Array,
): ConnectedGlyphComponent[] {
  const vis = new Uint8Array(width * height);
  const comps: ConnectedGlyphComponent[] = [];
  const minArea = Math.max(3, Math.round((width * height) / 3800));

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (!mask[start] || vis[start]) continue;
      const q = [start];
      vis[start] = 1;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      const pts: number[] = [];

      while (q.length > 0) {
        const idx = q.pop()!;
        pts.push(idx);
        const cx = idx % width;
        const cy = Math.floor(idx / width);
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cx + dx;
            if (nx < 0 || nx >= width) continue;
            const ni = ny * width + nx;
            if (mask[ni] && !vis[ni]) {
              vis[ni] = 1;
              q.push(ni);
            }
          }
        }
      }

      if (pts.length < minArea) continue;
      const w = maxX - minX + 1;
      const h = maxY - minY + 1;
      // Ignore horizontal/vertical border rules & selection lines near edges
      if ((w > width * 0.85 && h <= Math.max(5, height * 0.14)) || (h > height * 0.92 && w <= Math.max(5, width * 0.08))) {
        continue;
      }

      const bitmap = new Uint8Array(w * h);
      const ink = new Float32Array(w * h);
      for (const idx of pts) {
        const cx = idx % width;
        const cy = Math.floor(idx / width);
        const localIdx = (cy - minY) * w + (cx - minX);
        bitmap[localIdx] = 1;
        ink[localIdx] = inkField ? Math.max(0.25, inkField[idx]) : 1;
      }

      comps.push({
        minX,
        maxX,
        minY,
        maxY,
        w,
        h,
        area: pts.length,
        bitmap,
        ink,
      });
    }
  }

  comps.sort((a, b) => a.minX - b.minX);
  return comps;
}

/**
 * Merges two connected components into one combined bounding-box bitmap.
 */
function mergeComponents(a: ConnectedGlyphComponent, b: ConnectedGlyphComponent): ConnectedGlyphComponent {
  const minX = Math.min(a.minX, b.minX);
  const minY = Math.min(a.minY, b.minY);
  const maxX = Math.max(a.maxX, b.maxX);
  const maxY = Math.max(a.maxY, b.maxY);
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const bitmap = new Uint8Array(w * h);
  const ink = new Float32Array(w * h);

  const stamp = (c: ConnectedGlyphComponent) => {
    for (let y = 0; y < c.h; y++) {
      for (let x = 0; x < c.w; x++) {
        const srcIdx = y * c.w + x;
        if (!c.bitmap[srcIdx]) continue;
        const dstIdx = (c.minY - minY + y) * w + (c.minX - minX + x);
        bitmap[dstIdx] = 1;
        ink[dstIdx] = Math.max(ink[dstIdx], c.ink[srcIdx]);
      }
    }
  };
  stamp(a);
  stamp(b);

  return {
    minX,
    maxX,
    minY,
    maxY,
    w,
    h,
    area: a.area + b.area,
    bitmap,
    ink,
  };
}

/**
 * Safely re-attaches tiny disconnected top/side prong fragments (e.g. a broken right prong on ٣ or ٧)
 * strictly when the fragment is right above/beside a taller glyph inside its top/mid edge AND
 * clearly NOT a standalone Arabic-Indic zero dot (٠) or decimal/comma/colon.
 */
function healBrokenProngs(
  comps: ConnectedGlyphComponent[],
  medDigitH: number,
  lineTop: number,
  lineBot: number,
): ConnectedGlyphComponent[] {
  if (comps.length <= 1) return comps;
  const out: ConnectedGlyphComponent[] = comps.map((c) => ({ ...c }));
  const removed = new Set<number>();

  const maxTouchGap = Math.max(2.5, medDigitH * 0.14);

  for (let i = 0; i < out.length; i++) {
    if (removed.has(i)) continue;
    const frag = out[i];
    if (frag.h >= medDigitH * 0.56 || frag.w >= medDigitH * 0.65) continue;

    const fragCy = (frag.minY + frag.maxY) / 2;
    const relY = (fragCy - lineTop) / Math.max(1, lineBot - lineTop);
    const fragAspect = frag.w / Math.max(1, frag.h);

    // Protect genuine Arabic-Indic zero dots (٠): compact dot sitting near middle band (0.36..0.76)
    // OR genuine period/comma sitting near baseline (relY >= 0.72)
    const looksLikeStandaloneZero =
      relY >= 0.34 &&
      relY <= 0.78 &&
      fragAspect >= 0.55 &&
      fragAspect <= 1.75;
    if (looksLikeStandaloneZero) continue;

    // Look for a nearby major glyph whose top/upper-side edge is within maxTouchGap
    let bestHost = -1;
    let bestDist = Infinity;
    for (let j = 0; j < out.length; j++) {
      if (i === j || removed.has(j)) continue;
      const host = out[j];
      if (host.h < medDigitH * 0.68) continue;

      // Only merge if the combined width stays within single-digit bounds (<= 1.15 * medDigitH)
      const combW = Math.max(host.maxX, frag.maxX) - Math.min(host.minX, frag.minX) + 1;
      if (combW > medDigitH * 1.15) continue;

      // Compute pixel box gap between frag and host
      const dx = Math.max(0, host.minX - frag.maxX, frag.minX - host.maxX);
      const dy = Math.max(0, host.minY - frag.maxY, frag.minY - host.maxY);
      const dist = Math.hypot(dx, dy);

      if (dist <= maxTouchGap && frag.maxY <= host.minY + host.h * 0.6 && dist < bestDist) {
        bestDist = dist;
        bestHost = j;
      }
    }

    if (bestHost >= 0) {
      out[bestHost] = mergeComponents(out[bestHost], frag);
      removed.add(i);
    }
  }

  return out.filter((_, idx) => !removed.has(idx)).sort((a, b) => a.minX - b.minX);
}

interface GlyphStructuralFeatures {
  aspect: number;
  slopeCorr: number;
  holes: number;
  holeCenterY: number;
  holeCenterX: number;
  holeAreaRatio: number;
  avgTopSpan: number;
  topDip: number;
  topBandMaxRuns: number;
  topSplitRows: number;
  midSplitRows: number;
  botSplitRows: number;
  topWidthSum: number;
  botWidthSum: number;
  botCenterX: number;
  topCenterX: number;
  leftInkRatio: number;
  rightInkRatio: number;
  botLeftInkRatio: number;
  botRightInkRatio: number;
  topRightInkRatio: number;
  topLeftInkRatio: number;
  leftProfilePeaks: number;
  rightProfilePeaks: number;
  topEndWidthRatio: number;
  upperRightExtent: number;
  hasFourWaistWave: boolean;
}

function extractStructuralFeatures(comp: ConnectedGlyphComponent): GlyphStructuralFeatures {
  const { w, h, bitmap } = comp;
  const aspect = w / Math.max(1, h);

  let sumX = 0;
  let sumY = 0;
  let nPts = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!bitmap[y * w + x]) continue;
      sumX += x;
      sumY += y;
      nPts++;
    }
  }
  const meanX = sumX / Math.max(1, nPts);
  const meanY = sumY / Math.max(1, nPts);
  let covXY = 0;
  let varY = 0;
  let varX = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!bitmap[y * w + x]) continue;
      const dx = x - meanX;
      const dy = y - meanY;
      covXY += dx * dy;
      varX += dx * dx;
      varY += dy * dy;
    }
  }
  const slopeCorr = covXY / Math.max(1e-6, Math.sqrt(varX * varY));
  const holeInfo = countEnclosedHoles(bitmap, w, h);

  let topMidInk = 0;
  let topMidTot = 0;
  let topEdgeInk = 0;
  let topEdgeTot = 0;
  let botCxSum = 0;
  let botN = 0;
  let topCxSum = 0;
  let topN = 0;
  let leftInk = 0;
  let rightInk = 0;
  let botLeftInk = 0;
  let botRightInk = 0;
  let topRightInk = 0;
  let topLeftInk = 0;
  let topWidthSum = 0;
  let topWidthRows = 0;
  let botWidthSum = 0;
  let botWidthRows = 0;
  let midMaxSpan = 0;
  let waistMinSpan = 1;
  let botMaxSpan = 0;
  let upperRightExtent = 0;

  let leftProfilePeaks = 0;
  let prevLeftX = -1;
  let leftTrend = 0;
  let rightProfilePeaks = 0;
  let prevRightX = -1;
  let rightTrend = 0;

  let topBandMaxRuns = 1;
  let topSplitRows = 0;
  let midSplitRows = 0;
  let botSplitRows = 0;

  for (let y = 0; y < h; y++) {
    const ry = y / Math.max(1, h - 1);
    let rowMinX = w;
    let rowMaxX = -1;
    let runs = 0;
    let prevBit = 0;

    for (let x = 0; x < w; x++) {
      const bit = bitmap[y * w + x];
      const rx = x / Math.max(1, w - 1);
      if (bit === 1 && prevBit === 0) runs++;
      prevBit = bit;

      if (bit) {
        if (x < rowMinX) rowMinX = x;
        if (x > rowMaxX) rowMaxX = x;
        if (rx < 0.45) leftInk++;
        if (rx > 0.55) rightInk++;
        if (ry <= 0.35) {
          topCxSum += rx;
          topN++;
          if (rx > 0.55) topRightInk++;
          if (rx < 0.45) topLeftInk++;
        }
        if (ry >= 0.58) {
          botCxSum += rx;
          botN++;
          if (rx < 0.42) botLeftInk++;
          if (rx > 0.58) botRightInk++;
        }
      }

      if (ry <= 0.22) {
        if (rx >= 0.3 && rx <= 0.7) {
          topMidTot++;
          if (bit) topMidInk++;
        } else {
          topEdgeTot++;
          if (bit) topEdgeInk++;
        }
      }
    }

    if (ry <= 0.32 && runs > topBandMaxRuns) topBandMaxRuns = runs;
    if (ry <= 0.32 && runs >= 2) topSplitRows++;
    if (ry > 0.32 && ry <= 0.68 && runs >= 2) midSplitRows++;
    if (ry >= 0.58 && runs >= 2) botSplitRows++;

    const rowSpan = rowMaxX >= rowMinX ? (rowMaxX - rowMinX + 1) / Math.max(1, w) : 0;
    if (ry <= 0.26) {
      topWidthSum += rowSpan;
      topWidthRows++;
      if (rowMaxX >= 0) {
        upperRightExtent = Math.max(upperRightExtent, (rowMaxX + 1) / Math.max(1, w));
      }
    }
    if (ry >= 0.3 && ry <= 0.56) {
      if (rowSpan > midMaxSpan) midMaxSpan = rowSpan;
    }
    if (ry >= 0.58 && ry <= 0.78) {
      if (rowSpan > 0 && rowSpan < waistMinSpan) waistMinSpan = rowSpan;
    }
    if (ry >= 0.72) {
      botWidthSum += rowSpan;
      botWidthRows++;
      if (rowSpan > botMaxSpan) botMaxSpan = rowSpan;
    }

    if (rowMinX < w && ry >= 0.08 && ry <= 0.88) {
      if (prevLeftX >= 0) {
        const diff = rowMinX - prevLeftX;
        if (leftTrend <= 0 && diff > 0.5) leftProfilePeaks++;
        if (diff !== 0) leftTrend = diff;
      }
      prevLeftX = rowMinX;
    }
    if (rowMaxX >= 0 && ry >= 0.08 && ry <= 0.88) {
      if (prevRightX >= 0) {
        const diff = rowMaxX - prevRightX;
        if (rightTrend >= 0 && diff < -0.5) rightProfilePeaks++;
        if (diff !== 0) rightTrend = diff;
      }
      prevRightX = rowMaxX;
    }
  }

  const avgTopSpan = topWidthSum / Math.max(1, topWidthRows);
  const avgBotSpan = botWidthSum / Math.max(1, botWidthRows);

  const hasFourWaistWave =
    midMaxSpan >= 0.78 &&
    waistMinSpan <= 0.56 &&
    botMaxSpan >= 0.72 &&
    midMaxSpan - waistMinSpan >= 0.28 &&
    botMaxSpan - waistMinSpan >= 0.24;

  return {
    aspect,
    slopeCorr,
    holes: holeInfo.holes,
    holeCenterY: holeInfo.holeCenterY,
    holeCenterX: holeInfo.holeCenterX,
    holeAreaRatio: holeInfo.holeAreaRatio,
    avgTopSpan,
    topDip: topEdgeInk / Math.max(1, topEdgeTot) - topMidInk / Math.max(1, topMidTot),
    topBandMaxRuns,
    topSplitRows,
    midSplitRows,
    botSplitRows,
    topWidthSum: avgTopSpan,
    botWidthSum: avgBotSpan,
    botCenterX: botCxSum / Math.max(1, botN),
    topCenterX: topCxSum / Math.max(1, topN),
    leftInkRatio: leftInk / Math.max(1, nPts),
    rightInkRatio: rightInk / Math.max(1, nPts),
    botLeftInkRatio: botLeftInk / Math.max(1, botN),
    botRightInkRatio: botRightInk / Math.max(1, botN),
    topRightInkRatio: topRightInk / Math.max(1, topN),
    topLeftInkRatio: topLeftInk / Math.max(1, topN),
    leftProfilePeaks,
    rightProfilePeaks,
    topEndWidthRatio: avgTopSpan / Math.max(0.05, avgBotSpan),
    upperRightExtent,
    hasFourWaistWave,
  };
}

function classifySingleGlyphForScript(
  comp: ConnectedGlyphComponent,
  medDigitH: number,
  lineTop: number,
  lineBot: number,
  useArabicIndic: boolean,
  templates: GlyphTemplate[],
): { char: string; score: number } {
  const { w, h, ink } = comp;
  const f = extractStructuralFeatures(comp);

  // 1. Horizontal dash / minus
  if (f.aspect >= 1.65 && h <= medDigitH * 0.45) {
    return { char: '-', score: 0.9 };
  }

  // 2. Small dot / comma / Arabic-Indic zero (٠)
  if (h < medDigitH * 0.56 && w < medDigitH * 0.64) {
    const cy = (comp.minY + comp.maxY) / 2;
    const relY = (cy - lineTop) / Math.max(1, lineBot - lineTop);
    const extendsBelow = comp.maxY > lineBot + medDigitH * 0.12;
    if ((h > w * 1.48 && relY >= 0.68) || (extendsBelow && relY >= 0.72 && h > w * 1.15)) {
      return { char: ',', score: 0.85 };
    }
    if (useArabicIndic) {
      if (relY >= 0.2 && relY <= 0.84) return { char: '٠', score: 0.93 };
      return { char: '.', score: 0.74 };
    }
    // Under Western script, a mid-line dot is strongly unlikely to be '.' -> lower score so Arabic-Indic wins!
    if (relY >= 0.72) return { char: '.', score: 0.86 };
    return { char: '.', score: 0.32 };
  }

  // 3. Slash '/': taller than typical digit height and slopes top-right -> bottom-left
  if (
    (h >= medDigitH * 1.18 || (comp.maxY > lineBot + medDigitH * 0.14 && h >= medDigitH * 1.04)) &&
    f.slopeCorr < -0.44 &&
    f.aspect <= 0.88 &&
    f.holes === 0
  ) {
    return { char: '/', score: 0.95 };
  }

  // 4. Narrow vertical bar -> ١ or 1
  //    Must NOT be a bottom-flaring narrow Arabic-Indic ٤ (botW > topW * 1.5 && botLeftInkRatio >= 0.3)
  //    and must NOT have a wide top bar like ٦ or top hook like ٢.
  const looksLikeNarrowFour =
    useArabicIndic &&
    f.holes === 0 &&
    (f.hasFourWaistWave ||
      (f.botWidthSum >= f.topWidthSum * 1.45 &&
        f.botLeftInkRatio >= 0.3 &&
        f.botWidthSum >= 0.58));
  if (
    !looksLikeNarrowFour &&
    f.holes === 0 &&
    f.aspect <= 0.44 &&
    f.topBandMaxRuns <= 1 &&
    f.midSplitRows === 0 &&
    f.botSplitRows === 0 &&
    !(useArabicIndic && f.avgTopSpan >= 0.58 && f.botWidthSum <= 0.32 && f.botCenterX >= 0.78)
  ) {
    return { char: useArabicIndic ? '١' : '1', score: 0.91 };
  }

  const allowedChars = useArabicIndic
    ? ['١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩']
    : ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

  const scores = new Map<string, number>();
  for (const ch of allowedChars) {
    scores.set(ch, 0);
  }

  // 5. Template similarity (primary signal when browser fonts are loaded)
  const hasTemplates = templates.length > 0;
  if (hasTemplates) {
    const vec = inkToCenteredFeatureVector(ink, w, h);
    for (const tpl of templates) {
      if (!scores.has(tpl.char)) continue;
      const aspectDiff = Math.abs(f.aspect - tpl.aspect);
      const holePenalty = f.holes === tpl.holes ? 0.04 : f.holes > 0 && tpl.holes === 0 ? -0.14 : f.holes === 0 && tpl.holes > 0 ? -0.12 : 0;
      const sim = dotVectors(vec, tpl.vec) - aspectDiff * 0.22 + holePenalty;
      const prev = scores.get(tpl.char) ?? -Infinity;
      if (sim > prev) scores.set(tpl.char, sim);
    }
  }

  // 6. Calibrated structural priors:
  //    Soft weights in template mode so real font shapes win cleanly,
  //    stronger decisive weights when running headless without browser font templates.
  const k = hasTemplates ? 0.44 : 1.0;

  if (useArabicIndic) {
    const add = (ch: string, delta: number) => {
      scores.set(ch, (scores.get(ch) ?? 0) + delta * k);
    };

    // Closed holes -> ٥ or ٩ (NEVER double-hole Western 8, and penalize large hollow oval Western 0!)
    if (f.holes >= 2) {
      add('١', -0.6);
      add('٢', -0.6);
      add('٣', -0.6);
      add('٤', -0.6);
      add('٥', -0.5);
      add('٦', -0.6);
      add('٧', -0.6);
      add('٨', -0.6);
      add('٩', -0.5);
    } else if (f.holes === 1) {
      const looksLikeWesternZero =
        f.holeAreaRatio >= 0.2 &&
        f.holeCenterY >= 0.36 &&
        f.holeCenterY <= 0.64 &&
        f.aspect <= 0.78;
      if (looksLikeWesternZero) {
        add('٥', 0.14);
        add('٩', -0.15);
      } else if (f.holeCenterY < 0.47 && f.botCenterX >= 0.54) {
        add('٩', 0.6);
        add('٥', 0.12);
      } else {
        add('٥', 0.6);
        add('٩', 0.12);
      }
      add('١', -0.5);
      add('٢', -0.35);
      add('٣', -0.35);
      add('٤', -0.35);
      add('٦', -0.35);
      add('٧', -0.5);
      add('٨', -0.5);
    } else {
      add('٥', -0.35);
      add('٩', -0.2);
    }

    // ٨ (inverted-V): wide split bottom, narrow top
    if (f.botSplitRows >= Math.max(2, Math.floor(h * 0.15)) && f.botWidthSum > f.topWidthSum * 1.1 && f.topSplitRows <= 2) {
      add('٨', 0.64);
    }

    // ٧ (V-shape): two upper arms persisting into mid band, converging toward bottom center
    if (
      f.topSplitRows >= 1 &&
      f.midSplitRows >= Math.max(1, Math.floor(h * 0.1)) &&
      f.topEndWidthRatio >= 1.18 &&
      f.botSplitRows === 0 &&
      Math.abs(f.botCenterX - 0.5) < 0.28
    ) {
      add('٧', 0.64);
    } else if (
      f.topSplitRows >= 1 &&
      f.midSplitRows >= Math.max(1, Math.floor(h * 0.1)) &&
      f.topEndWidthRatio >= 1.25 &&
      f.botCenterX >= 0.3 &&
      f.botCenterX <= 0.72
    ) {
      add('٧', 0.46);
    }

    // ٦: wide solid flat top bar + vertical stem dropping strongly on the RIGHT edge
    //    Must have aspect >= 0.48 so narrow vertical ١ (aspect ~0.30-0.42) never becomes ٦!
    if (
      f.holes === 0 &&
      f.aspect >= 0.48 &&
      f.topBandMaxRuns === 1 &&
      f.midSplitRows === 0 &&
      f.botSplitRows === 0 &&
      f.avgTopSpan >= 0.56 &&
      f.topDip <= 0.18 &&
      f.botCenterX >= 0.64 &&
      f.botLeftInkRatio <= 0.14 &&
      f.topWidthSum >= f.botWidthSum * 1.55
    ) {
      add('٦', 0.66);
      add('٢', -0.28);
      add('٣', -0.24);
      add('١', -0.25);
    }

    // ٤ (Arabic-Indic zig-zag):
    // Narrow top, wider/flaring bottom or left/right zig-zag contour, NO wide top hook, NO split mid band
    if (looksLikeNarrowFour) {
      add('٤', 0.68);
      add('١', -0.3);
    } else if (f.holes === 0 && f.botSplitRows === 0 && f.midSplitRows === 0) {
      const looksLikeFour =
        f.avgTopSpan < 0.68 &&
        f.botCenterX >= 0.25 &&
        f.botCenterX <= 0.74 &&
        (f.leftProfilePeaks >= 1 || f.rightProfilePeaks >= 1) &&
        f.topBandMaxRuns <= 2 &&
        Math.abs(f.slopeCorr) < 0.55;
      if (looksLikeFour && (f.leftProfilePeaks >= 2 || (f.topLeftInkRatio < 0.32 && f.rightInkRatio >= 0.48))) {
        add('٤', 0.56);
      } else if (f.leftProfilePeaks >= 2 && f.avgTopSpan < 0.62) {
        add('٤', 0.38);
      }
    }

    // ٣ vs ٢:
    // ٣ has 3 top prongs (topBandMaxRuns >= 3) OR a multi-tooth wider top extending right.
    // ٢ has at most 2 top prongs (topBandMaxRuns <= 2) that merge above mid-band (midSplitRows === 0),
    // with a wide top bar/hook tapering down into a single narrow stem.
    if (f.holes === 0 && f.botSplitRows === 0 && f.midSplitRows === 0) {
      if (f.topBandMaxRuns >= 3) {
        add('٣', 0.68);
        add('٢', -0.24);
      } else if (f.topSplitRows >= 1 && f.avgTopSpan >= 0.7 && f.botWidthSum <= 0.42) {
        // Classic ٢ hook (top 2 horns merge above mid band into a single dropping stem)
        add('٢', 0.58);
        add('٣', -0.08);
      } else if (f.botCenterX <= 0.56 && f.topWidthSum >= f.botWidthSum * 1.15 && f.aspect >= 0.52) {
        add('٢', 0.42);
      }
    }

    // Fallback ١ if genuinely narrow vertical bar with no left/bottom flare
    if (
      !looksLikeNarrowFour &&
      f.holes === 0 &&
      f.aspect <= 0.48 &&
      f.avgTopSpan <= 0.56 &&
      f.midSplitRows === 0 &&
      f.botSplitRows === 0
    ) {
      add('١', 0.32);
    }
  } else {
    const add = (ch: string, delta: number) => {
      scores.set(ch, (scores.get(ch) ?? 0) + delta * k);
    };

    if (f.holes >= 2) {
      add('8', 0.85);
    } else if (f.holes === 1) {
      if (f.holeAreaRatio >= 0.2 && f.holeCenterY >= 0.36 && f.holeCenterY <= 0.64) {
        add('0', 0.78);
      } else if (f.holeAreaRatio >= 0.14 && f.holeCenterY >= 0.36 && f.holeCenterY <= 0.64) {
        add('0', 0.58);
      } else if (f.holeCenterY < 0.46) {
        add('9', 0.56);
        add('4', 0.22);
      } else {
        add('6', 0.54);
        add('4', 0.18);
      }
    } else {
      add('0', -0.35);
      add('8', -0.35);
      if (f.aspect <= 0.48) add('1', 0.45);
      if (f.topWidthSum > f.botWidthSum * 1.15 && f.slopeCorr < -0.2) add('7', 0.35);
      if (f.midSplitRows >= 1 && f.leftInkRatio < 0.35) add('3', 0.28);
    }
  }

  let bestChar = useArabicIndic ? '١' : '1';
  let bestScore = -Infinity;
  for (const [ch, sc] of scores.entries()) {
    if (sc > bestScore) {
      bestScore = sc;
      bestChar = ch;
    }
  }

  // Convert raw similarity/prior score into honest [0..0.97] confidence
  const confidence = hasTemplates
    ? Math.max(0.32, Math.min(0.97, 0.38 + bestScore * 0.62))
    : Math.max(0.35, Math.min(0.92, 0.56 + bestScore * 0.36));

  return { char: bestChar, score: confidence };
}

/**
 * Scores a full component sequence under one candidate script (Arabic-Indic vs Western).
 */
function evaluateSequenceForScript(
  comps: ConnectedGlyphComponent[],
  medDigitH: number,
  lineTop: number,
  lineBot: number,
  useArabicIndic: boolean,
  templates: GlyphTemplate[],
): { text: string; avgScore: number; rawScriptEvidence: number } {
  const skipSet = new Set<number>();
  const tokens: Array<{ minX: number; char: string; score: number }> = [];

  // Merge vertically stacked colon dots (':')
  for (let i = 0; i < comps.length; i++) {
    if (skipSet.has(i)) continue;
    const a = comps[i];
    if (a.h < medDigitH * 0.48 && a.w < medDigitH * 0.55) {
      const aCx = (a.minX + a.maxX) / 2;
      for (let j = i + 1; j < comps.length; j++) {
        if (skipSet.has(j)) continue;
        const b = comps[j];
        if (b.h >= medDigitH * 0.48 || b.w >= medDigitH * 0.55) continue;
        const bCx = (b.minX + b.maxX) / 2;
        if (Math.abs(aCx - bCx) <= Math.max(4, medDigitH * 0.35)) {
          skipSet.add(i);
          skipSet.add(j);
          tokens.push({ minX: Math.min(a.minX, b.minX), char: ':', score: 0.9 });
          break;
        }
      }
    }
  }

  let evidence = 0;
  for (let i = 0; i < comps.length; i++) {
    if (skipSet.has(i)) continue;
    const comp = comps[i];
    const res = classifySingleGlyphForScript(comp, medDigitH, lineTop, lineBot, useArabicIndic, templates);
    tokens.push({ minX: comp.minX, char: res.char, score: res.score });

    // Strong unambiguous cross-script shape evidence
    if (useArabicIndic && res.char === '٠') evidence += 0.28;
    if (!useArabicIndic && (res.char === '0' || res.char === '8') && res.score >= 0.72) evidence += 0.32;
  }

  tokens.sort((a, b) => a.minX - b.minX);
  const text = tokens.map((t) => t.char).join('');
  const avgScore =
    tokens.reduce((s, t) => s + t.score, 0) / Math.max(1, tokens.length);

  return {
    text,
    avgScore,
    rawScriptEvidence: avgScore + evidence / Math.max(1, tokens.length),
  };
}

/**
 * Pure algorithm (no DOM required) to detect and recognize isolated Arabic-Indic or Western
 * numerals/dates/amounts from a grayscale luminance buffer.
 * Supports dual-script head-to-head scoring ('auto') so Western digits elsewhere on the same
 * receipt never break Arabic-Indic numbers or vice versa!
 */
export function recognizeNumericLuminanceBuffer(
  lum: Float32Array,
  width: number,
  height: number,
  preferArabicIndic = true,
  scriptMode: NumericScriptMode = 'auto',
): NumericRecognitionResult {
  const empty: NumericRecognitionResult = {
    text: '',
    confidence: 0,
    componentCount: 0,
    isNonCursiveNumeric: false,
    usedArabicIndic: preferArabicIndic,
    scriptMargin: 0,
  };
  if (width < 4 || height < 4 || lum.length < width * height) return empty;

  const normLum = normalizeLuminanceToWhite(lum, width, height);
  // Upscale tiny receipt crops smoothly (up to 3x) BEFORE thresholding so thin strokes stay connected
  const scale = height < 34 ? Math.min(3.0, Math.max(1.5, 42 / Math.max(8, height))) : 1.0;
  const up = upscaleLuminanceBilinear(normLum, width, height, scale);
  const { mask, inkField } = extractMaskAndInk(up.lum, up.width, up.height);
  const rawComps = extractConnectedComponents(mask, up.width, up.height, inkField);

  if (rawComps.length === 0) return empty;

  const heights = rawComps.map((c) => c.h).sort((a, b) => a - b);
  const medAllH = heights[Math.floor(heights.length * 0.5)] || 10;

  // Reject cursive Arabic text lines:
  // Arabic ligatures are much wider than median glyph height (e.g. يخ, تار, رقم) even when descenders inflate c.h!
  const hasWideLigature = rawComps.some(
    (c) =>
      c.h > medAllH * 0.42 &&
      (c.w > Math.max(medAllH * 1.48, c.h * 1.48) ||
        (c.w > medAllH * 1.45 && c.h > medAllH * 1.28)),
  );
  if (hasWideLigature) {
    return { ...empty, componentCount: rawComps.length };
  }

  const smallComps = rawComps.filter((c) => c.h < medAllH * 0.52 && c.w < medAllH * 0.65);
  const majorComps = rawComps.filter((c) => c.h >= medAllH * 0.52);
  if (majorComps.length === 0) {
    return { ...empty, componentCount: rawComps.length };
  }

  // Reject vertical diacritic dot stacks sitting directly above/below major glyphs (Arabic letters like ت ي ن ب ج خ)
  let stackedDotPairs = 0;
  for (const dot of smallComps) {
    const dotCx = (dot.minX + dot.maxX) / 2;
    const dotCy = (dot.minY + dot.maxY) / 2;
    const sitsAboveOrBelowMajor = majorComps.some(
      (maj) =>
        dotCx >= maj.minX - 2 &&
        dotCx <= maj.maxX + 2 &&
        (dotCy < maj.minY || dotCy > maj.maxY || (maj.w > medAllH * 1.15 && dotCy < maj.minY + maj.h * 0.45)),
    );
    if (sitsAboveOrBelowMajor) stackedDotPairs++;
  }
  if (
    stackedDotPairs >= 2 ||
    (stackedDotPairs > 0 && stackedDotPairs >= smallComps.length && rawComps.length <= 6)
  ) {
    return { ...empty, componentCount: rawComps.length };
  }

  const majHeights0 = majorComps.map((c) => c.h).sort((a, b) => a - b);
  const medDigitH0 = majHeights0[Math.floor(majHeights0.length * 0.5)] || medAllH;

  // Guard multi-line crops
  const maxVerticalSpan =
    Math.max(...majorComps.map((c) => c.maxY)) - Math.min(...majorComps.map((c) => c.minY));
  if (maxVerticalSpan > medDigitH0 * 2.35) {
    return { ...empty, componentCount: rawComps.length };
  }

  const digitBand0 = majorComps.filter((c) => c.h >= medDigitH0 * 0.72 && c.h <= medDigitH0 * 1.24);
  const bandRef0 = digitBand0.length > 0 ? digitBand0 : majorComps;
  const lineTop0 = bandRef0.reduce((s, c) => s + c.minY, 0) / bandRef0.length;
  const lineBot0 = bandRef0.reduce((s, c) => s + c.maxY, 0) / bandRef0.length;

  // Heal broken thin top/side prongs (like a 1px crack on ٣ or ٧) WITHOUT merging standalone ٠ dots!
  const comps = healBrokenProngs(rawComps, medDigitH0, lineTop0, lineBot0);

  const majComps = comps.filter((c) => c.h >= medAllH * 0.52);
  const majHeights = (majComps.length > 0 ? majComps : comps).map((c) => c.h).sort((a, b) => a - b);
  const medDigitH = majHeights[Math.floor(majHeights.length * 0.5)] || medDigitH0;

  const digitBand = (majComps.length > 0 ? majComps : comps).filter(
    (c) => c.h >= medDigitH * 0.72 && c.h <= medDigitH * 1.24,
  );
  const bandRef = digitBand.length > 0 ? digitBand : majComps.length > 0 ? majComps : comps;
  const lineTop = bandRef.reduce((s, c) => s + c.minY, 0) / bandRef.length;
  const lineBot = bandRef.reduce((s, c) => s + c.maxY, 0) / bandRef.length;

  const templates = buildBrowserTemplates();

  if (scriptMode === 'arabic-indic') {
    const ar = evaluateSequenceForScript(comps, medDigitH, lineTop, lineBot, true, templates);
    return {
      text: ar.text,
      confidence: Math.max(0.35, Math.min(0.96, ar.avgScore)),
      componentCount: ar.text.length,
      isNonCursiveNumeric: true,
      usedArabicIndic: true,
      scriptMargin: 0.25,
    };
  }

  if (scriptMode === 'western') {
    const we = evaluateSequenceForScript(comps, medDigitH, lineTop, lineBot, false, templates);
    return {
      text: we.text,
      confidence: Math.max(0.35, Math.min(0.96, we.avgScore)),
      componentCount: we.text.length,
      isNonCursiveNumeric: true,
      usedArabicIndic: false,
      scriptMargin: 0.25,
    };
  }

  // Dual-script head-to-head evaluation ('auto') with gentle soft bias from context (never a hard ban!)
  const ar = evaluateSequenceForScript(comps, medDigitH, lineTop, lineBot, true, templates);
  const we = evaluateSequenceForScript(comps, medDigitH, lineTop, lineBot, false, templates);

  const softBias = preferArabicIndic ? 0.045 : -0.045;
  const chooseArabic = ar.rawScriptEvidence + softBias >= we.rawScriptEvidence;
  const chosen = chooseArabic ? ar : we;
  const margin = Math.abs(ar.rawScriptEvidence + softBias - we.rawScriptEvidence);

  return {
    text: chosen.text,
    confidence: Math.max(0.35, Math.min(0.96, chosen.avgScore)),
    componentCount: chosen.text.length,
    isNonCursiveNumeric: true,
    usedArabicIndic: chooseArabic,
    scriptMargin: Number(margin.toFixed(3)),
  };
}

/**
 * Checks whether existing scanned blocks on the paper predominantly use Arabic-Indic digits (٠-٩).
 * Used ONLY as a gentle tie-breaker bias — never to ban a script!
 */
export function doesPaperPreferArabicIndicDigits(existingBlocks?: TextBlock[]): boolean {
  if (!existingBlocks || existingBlocks.length === 0) return true;
  let arabicIndicHits = 0;
  let westernHits = 0;
  let arabicLetterBlocks = 0;
  let latinLetterBlocks = 0;
  for (const b of existingBlocks) {
    const arMatches = b.text.match(/[\u0660-\u0669]/g);
    const enMatches = b.text.match(/[0-9]/g);
    arabicIndicHits += arMatches ? arMatches.length : 0;
    westernHits += enMatches ? enMatches.length : 0;
    if (/[\u0621-\u064A]/.test(b.text)) arabicLetterBlocks++;
    if (/[A-Za-z]{2,}/.test(b.text)) latinLetterBlocks++;
  }
  if (arabicIndicHits > 0 && arabicIndicHits >= westernHits * 0.35) return true;
  if (westernHits > 0 && arabicIndicHits === 0) {
    // Still prefer Arabic-Indic as a soft tie-breaker on predominantly Arabic documents!
    return arabicLetterBlocks > latinLetterBlocks;
  }
  return arabicLetterBlocks >= latinLetterBlocks;
}

/**
 * Detects classic Tesseract Arabic-Indic numeral corruption patterns such as:
 * "7i1/17/1i", "FYYVEVYTY", "٠١/١", mixed "٠1١١75979751", trailing ©/" noise, etc.
 */
export function looksLikeCorruptedNumericOcr(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;

  // Stray OCR symbols often emitted when Tesseract misreads Arabic-Indic digits
  if (/[0-9\u0660-\u0669]/.test(clean) && /[©®™"'«»`_|!§£¢¥~^\\]/.test(clean)) {
    return true;
  }

  // Mixed digits with stray Latin letters like i, l, I, L, o, O, Y, V, T, E around digits/slashes
  if (/[0-9\u0660-\u0669]/.test(clean) && /[ilIL!|]{1,2}/.test(clean) && !/[A-Za-z]{3,}/.test(clean)) {
    return true;
  }

  // All-uppercase gibberish token with very few vowels (e.g. "FYYVEVYTY" from Tesseract reading ٣١١٠٧٤٧٧٦١)
  if (/^[A-Z]{6,}$/.test(clean)) {
    const vowels = (clean.match(/[AEIOU]/g) || []).length;
    if (vowels <= 1 && vowels / clean.length < 0.18) return true;
  }

  // Mixed Western digits (0-9) and Arabic-Indic digits (٠-٩) within the same numeric token
  if (
    /[0-9]/.test(clean) &&
    /[\u0660-\u0669]/.test(clean) &&
    /^[\d\u0660-\u0669/.\-:,;\s]+$/.test(clean)
  ) {
    return true;
  }

  // Very short slash fragments like "٠١/١" or "٠/١"
  if (/^[\u0660-\u06690-9/:\-.]+$/.test(clean) && clean.includes('/') && clean.length <= 5) {
    return true;
  }

  // Suspicious irregular comma inside a numeric ID (e.g. "711,717711" — NOT valid thousands grouping like "1,250,000"!)
  if (/^[0-9\u0660-\u0669,]+$/.test(clean) && clean.includes(',')) {
    const parts = clean.split(',');
    const invalidThousands = parts.slice(1).some((p) => p.length !== 3);
    if (invalidThousands) return true;
  }

  return false;
}

export function normalizeDigitsToScript(text: string, useArabicIndic: boolean): string {
  const fromPersian = text.replace(/[۰-۹]/g, (d) => PERSIAN_TO_ARABIC_INDIC_MAP[d] ?? d);
  if (useArabicIndic) {
    return fromPersian.replace(/[0-9]/g, (d) => ARABIC_INDIC_MAP[d] ?? d);
  }
  return fromPersian.replace(/[\u0660-\u0669]/g, (d) => WESTERN_MAP[d] ?? d);
}

export function isArabicIndicDigitString(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && [...t].every((ch) => ARABIC_DIGITS_SET.has(ch) || '/-.:, '.includes(ch));
}

export function isWesternDigitString(text: string): boolean {
  const t = text.trim();
  return t.length > 0 && [...t].every((ch) => WESTERN_DIGITS_SET.has(ch) || '/-.:, '.includes(ch));
}

/**
 * Extracts luminance from an HTMLCanvasElement and runs non-cursive Arabic-Indic / Western numeric recognition.
 */
export function recognizeNumericCanvas(
  canvas: HTMLCanvasElement,
  preferArabicIndic = true,
  scriptMode: NumericScriptMode = 'auto',
): NumericRecognitionResult {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width < 4 || canvas.height < 4) {
    return {
      text: '',
      confidence: 0,
      componentCount: 0,
      isNonCursiveNumeric: false,
      usedArabicIndic: preferArabicIndic,
      scriptMargin: 0,
    };
  }
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const lum = new Float32Array(canvas.width * canvas.height);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    lum[i] = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
  }
  return recognizeNumericLuminanceBuffer(lum, canvas.width, canvas.height, preferArabicIndic, scriptMode);
}
