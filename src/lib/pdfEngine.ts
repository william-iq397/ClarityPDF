import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';
import type { BoundingBoxNorm, FontCategory, PageState, TextBlock, TextStyle } from '../types/pdf';
import type { TokenUsageMetrics } from './tokenUsage';
import {
  containsArabic,
  detectDirection,
  ensureFontLoaded,
  isGarbledArabicOrSparseText,
  matchFontByCategory,
  matchFontFromPdfName,
} from './fonts';
import {
  autoCalibrateStyleToOriginal,
  captureRegionComparisonPair,
  renderBrushStrokesToCanvas,
  renderEditedBlockPatch,
  renderOriginalBoxErasePatch,
  renderPageAfterCompositeCanvas,
  renderSingleBrushStrokePatch,
  sampleBlockPixels,
  snapBoxToInk,
} from './imageForensics';
import {
  buildWholePaperAiSummary,
  buildWholePaperContext,
  createWholePaperOverviewImage,
  harmonizeBlocksWithWholePaper,
} from './wholePaperContext';

// Bundle worker locally so it works in sandboxed iframes and offline environments
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface LoadedPdfSession {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  originalBytes: Uint8Array;
  fileName: string;
  pageCount: number;
  pageCanvases: Map<number, HTMLCanvasElement>;
}

function makeId(prefix = 'blk'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function cloneStyle(s: TextStyle): TextStyle {
  return { ...s };
}

/**
 * Loads a PDF file from ArrayBuffer and initializes the rendering session.
 */
export async function loadPdfFile(file: File): Promise<LoadedPdfSession> {
  const buffer = await file.arrayBuffer();
  const originalBytes = new Uint8Array(buffer.slice(0));
  const loadingTask = pdfjsLib.getDocument({
    data: originalBytes.slice(0),
    useSystemFonts: true,
  });
  const pdfDoc = await loadingTask.promise;

  return {
    pdfDoc,
    originalBytes,
    fileName: file.name,
    pageCount: pdfDoc.numPages,
    pageCanvases: new Map(),
  };
}

/**
 * Renders a PDF page to a high-resolution offscreen canvas (cached for crisp preview & pixel sampling).
 */
export async function renderPageToCanvas(
  session: LoadedPdfSession,
  pageIndex: number,
  targetLongSide = 1850,
): Promise<{
  canvas: HTMLCanvasElement;
  widthPt: number;
  heightPt: number;
  rotationDeg: number;
  thumbnailUrl: string;
}> {
  const page = await session.pdfDoc.getPage(pageIndex + 1);
  const unscaledViewport = page.getViewport({ scale: 1 });
  const widthPt = unscaledViewport.width;
  const heightPt = unscaledViewport.height;
  const rotationDeg = page.rotate || 0;

  const existing = session.pageCanvases.get(pageIndex);
  if (existing) {
    const thumb = makeThumbnail(existing);
    return { canvas: existing, widthPt, heightPt, rotationDeg, thumbnailUrl: thumb };
  }

  const longSide = Math.max(widthPt, heightPt);
  const scale = Math.max(1.5, Math.min(3.0, targetLongSide / longSide));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas,
  }).promise;

  session.pageCanvases.set(pageIndex, canvas);
  const thumbnailUrl = makeThumbnail(canvas);

  return { canvas, widthPt, heightPt, rotationDeg, thumbnailUrl };
}

function makeThumbnail(source: HTMLCanvasElement): string {
  const maxW = 140;
  const ratio = source.height / Math.max(1, source.width);
  const c = document.createElement('canvas');
  c.width = maxW;
  c.height = Math.max(1, Math.round(maxW * ratio));
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.drawImage(source, 0, 0, c.width, c.height);
  }
  return c.toDataURL('image/jpeg', 0.72);
}

interface RawRun {
  text: string;
  x: number; // px in viewport
  y: number; // top px in viewport
  w: number;
  h: number;
  baselineY: number;
  fontSizePx: number;
  fontName: string;
  rawFontName: string;
  angleDeg: number;
}

/**
 * Extracts native digital PDF text items, splitting wide horizontal column gaps
 * so individual fields, numbers, and table cells remain separately editable.
 */
export async function extractNativeBlocks(
  session: LoadedPdfSession,
  pageIndex: number,
  pageCanvas: HTMLCanvasElement,
  widthPt: number,
  heightPt: number,
): Promise<{ blocks: TextBlock[]; needsVisualOcr: boolean }> {
  const page = await session.pdfDoc.getPage(pageIndex + 1);
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const scaleX = cw / widthPt;
  const scaleY = ch / heightPt;
  const viewport = page.getViewport({ scale: scaleX });

  const textContent = await page.getTextContent();
  const styles = textContent.styles || {};

  const runs: RawRun[] = [];
  const rawTexts: string[] = [];

  for (const item of textContent.items as any[]) {
    if (!item || typeof item.str !== 'string') continue;
    const str = item.str;
    if (!str.trim()) continue;
    rawTexts.push(str);

    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const fontHeightPx = Math.hypot(tx[2], tx[3]) || Math.abs(item.height * scaleY) || 12;
    const angleDeg = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;
    const widthPx = Math.max(2, Math.abs(item.width * scaleX));
    const baselineY = tx[5];
    const topY = baselineY - fontHeightPx * 0.88;
    const x = tx[4];

    const styleObj = styles[item.fontName];
    const rawFontName = [item.fontName || '', styleObj?.fontFamily || ''].join(' ');

    runs.push({
      text: str,
      x,
      y: topY,
      w: widthPx,
      h: Math.max(fontHeightPx * 1.12, 8),
      baselineY,
      fontSizePx: fontHeightPx,
      fontName: item.fontName || '',
      rawFontName,
      angleDeg,
    });
  }

  const sparseOrBroken = isGarbledArabicOrSparseText(rawTexts);
  if (runs.length === 0) {
    return { blocks: [], needsVisualOcr: true };
  }

  // Group runs on the same baseline when close horizontally and matching height/angle
  runs.sort((a, b) => {
    if (Math.abs(a.baselineY - b.baselineY) > Math.min(a.h, b.h) * 0.45) {
      return a.baselineY - b.baselineY;
    }
    return a.x - b.x;
  });

  const groups: RawRun[][] = [];
  for (const run of runs) {
    let placed = false;
    for (let i = groups.length - 1; i >= Math.max(0, groups.length - 8); i--) {
      const grp = groups[i];
      const last = grp[grp.length - 1];
      const sameLine = Math.abs(run.baselineY - last.baselineY) <= Math.min(run.h, last.h) * 0.38;
      const similarSize = Math.abs(run.fontSizePx - last.fontSizePx) <= Math.max(2.5, last.fontSizePx * 0.25);
      const sameAngle = Math.abs(run.angleDeg - last.angleDeg) < 4;
      const gap = run.x - (last.x + last.w);
      // Split across clear column/key-value gaps so individual fields stay distinct!
      const maxGap = Math.max(last.fontSizePx * 0.95, 10);

      if (sameLine && similarSize && sameAngle && gap >= -last.fontSizePx * 0.5 && gap <= maxGap) {
        grp.push(run);
        placed = true;
        break;
      }
    }
    if (!placed) {
      groups.push([run]);
    }
  }

  const blocks: TextBlock[] = [];
  for (const grp of groups) {
    // Reconstruct spaces accurately based on horizontal gaps
    grp.sort((a, b) => a.x - b.x);
    let combinedText = '';
    for (let i = 0; i < grp.length; i++) {
      const curr = grp[i];
      if (i > 0) {
        const prev = grp[i - 1];
        const gap = curr.x - (prev.x + prev.w);
        if (gap > curr.fontSizePx * 0.2 && !combinedText.endsWith(' ') && !curr.text.startsWith(' ')) {
          combinedText += ' ';
        }
      }
      combinedText += curr.text;
    }

    combinedText = combinedText.trim();
    if (!combinedText) continue;

    const minX = Math.max(0, Math.min(...grp.map((r) => r.x)));
    const minY = Math.max(0, Math.min(...grp.map((r) => r.y)));
    const maxX = Math.min(cw, Math.max(...grp.map((r) => r.x + r.w)));
    const maxY = Math.min(ch, Math.max(...grp.map((r) => r.y + r.h)));

    if (maxX - minX < 3 || maxY - minY < 3) continue;

    const box: BoundingBoxNorm = {
      x: minX / cw,
      y: minY / ch,
      w: (maxX - minX) / cw,
      h: (maxY - minY) / ch,
    };

    const avgFontPx = grp.reduce((s, r) => s + r.fontSizePx, 0) / grp.length;
    const avgAngle = grp.reduce((s, r) => s + r.angleDeg, 0) / grp.length;
    const first = grp[0];

    const matchedFont = matchFontFromPdfName(first.rawFontName, combinedText);
    const dir = detectDirection(combinedText);

    // Pixel forensics directly on the rendered PDF page to clone EXACT ink color & local bg
    const sampled = sampleBlockPixels(pageCanvas, box);

    const fontSizePt = Math.max(5, Math.min(144, (avgFontPx / ch) * heightPt));
    const isActuallyGrainy = sampled.grainStdDev > 2.2;

    const style: TextStyle = {
      fontFamily: matchedFont.fontFamily,
      fontCategory: matchedFont.fontCategory,
      fontSizePt: Number(fontSizePt.toFixed(1)),
      fontWeight: matchedFont.fontWeight,
      italic: matchedFont.italic,
      color: sampled.inkHex,
      align: dir === 'rtl' ? 'right' : 'left',
      direction: dir,
      letterSpacingPt: 0,
      lineHeight: 1.18,
      rotationDeg: Math.abs(avgAngle) < 0.8 ? 0 : Number(avgAngle.toFixed(1)),
      opacity: isActuallyGrainy ? sampled.inkOpacity : 1,
      blurPx: isActuallyGrainy ? sampled.estimatedBlurPx : 0,
      grainStrength: isActuallyGrainy ? 0.75 : 0,
    };

    blocks.push({
      id: makeId('nat'),
      pageIndex,
      source: 'native',
      originalText: combinedText,
      text: combinedText,
      box,
      originalBox: { ...box },
      offsetXPt: 0,
      offsetYPt: 0,
      eraseBackground: true,
      bgColorHint: sampled.bgHex,
      style,
      originalStyle: cloneStyle(style),
      confidence: 0.96,
      isCustomFit: false,
      hasUnderline: sampled.hasBottomRule,
      fitMode: 'auto',
    });
  }

  const harmonizedBlocks = harmonizeBlocksWithWholePaper(blocks, pageCanvas, heightPt, {
    preserveExplicitAlign: false,
  });

  // Only auto-run visual OCR when the PDF genuinely lacks readable text (scans/photos/garbled CID encoding).
  // Digital PDFs (including English, numbers, and readable Arabic) open instantaneously.
  return { blocks: harmonizedBlocks, needsVisualOcr: sparseOrBroken };
}

function canvasToJpegBase64(canvas: HTMLCanvasElement, maxSide = 1600, quality = 0.86): string {
  const w = canvas.width;
  const h = canvas.height;
  const longSide = Math.max(w, h);
  if (longSide <= maxSide) {
    return canvas.toDataURL('image/jpeg', quality);
  }
  const ratio = maxSide / longSide;
  const tmp = document.createElement('canvas');
  tmp.width = Math.max(1, Math.round(w * ratio));
  tmp.height = Math.max(1, Math.round(h * ratio));
  const ctx = tmp.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0, tmp.width, tmp.height);
  return tmp.toDataURL('image/jpeg', quality);
}

interface ServerAnalyzeResponse {
  isScannedOrPhoto: boolean;
  estimatedBlur: number;
  estimatedGrain: number;
  tokenUsage?: TokenUsageMetrics;
  blocks: Array<{
    text: string;
    box_2d: [number, number, number, number];
    direction: 'ltr' | 'rtl';
    fontCategory: FontCategory;
    fontWeight: number;
    italic: boolean;
    align: 'left' | 'center' | 'right';
    textColor: string;
    bgColor: string;
    rotationDeg: number;
    confidence: number;
  }>;
}

/**
 * Estimates crisp font size in PDF points from a detected bounding box height.
 * Arabic script glyphs generally include deeper ascenders/descenders than Latin cap height.
 */
function estimateFontSizePt(boxHNorm: number, pageHeightPt: number, text: string, linesCount = 1): number {
  const lineH = (boxHNorm * pageHeightPt) / Math.max(1, linesCount);
  const hasArabic = containsArabic(text);
  const factor = hasArabic ? 0.68 : 0.78;
  return Math.max(5.5, Math.min(120, Number((lineH * factor).toFixed(1))));
}

/**
 * Runs deep precision visual detection on a full page via server-side Gemini endpoint,
 * then calibrates every detected block with exact pixel-sampled ink color, bg gradient, blur, and grain.
 */
export async function analyzePageWithAI(
  pageCanvas: HTMLCanvasElement,
  pageIndex: number,
  heightPt: number,
  cropNorm?: BoundingBoxNorm,
  signal?: AbortSignal,
  existingBlocks?: TextBlock[],
): Promise<{
  blocks: TextBlock[];
  isScannedOrPhoto: boolean;
  estimatedBlur: number;
  estimatedGrain: number;
  tokenUsage?: TokenUsageMetrics;
}> {
  let targetCanvas = pageCanvas;
  const mode: 'full' | 'region' = cropNorm ? 'region' : 'full';
  let fullPageImageBase64: string | undefined;

  if (cropNorm) {
    const sx = Math.max(0, Math.floor(cropNorm.x * pageCanvas.width));
    const sy = Math.max(0, Math.floor(cropNorm.y * pageCanvas.height));
    const sw = Math.max(8, Math.min(pageCanvas.width - sx, Math.ceil(cropNorm.w * pageCanvas.width)));
    const sh = Math.max(8, Math.min(pageCanvas.height - sy, Math.ceil(cropNorm.h * pageCanvas.height)));
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    const cctx = cropCanvas.getContext('2d')!;
    cctx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    targetCanvas = cropCanvas;
    // Send lightweight full-page overview with crop highlighted so AI sees the whole paper!
    fullPageImageBase64 = createWholePaperOverviewImage(pageCanvas, cropNorm, 580, 0.56);
  }

  const wholePaperSummary = buildWholePaperAiSummary(existingBlocks ?? [], pageCanvas, heightPt);
  const dataUrl = canvasToJpegBase64(targetCanvas, cropNorm ? 840 : 960, cropNorm ? 0.8 : 0.68);
  const response = await fetch('/api/analyze-page', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      imageBase64: dataUrl,
      fullPageImageBase64,
      wholePaperSummary,
      mimeType: 'image/jpeg',
      width: targetCanvas.width,
      height: targetCanvas.height,
      mode,
    }),
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload?.error || `Detection failed (${response.status}).`);
  }

  const data = (await response.json()) as ServerAnalyzeResponse;
  const wholePaperCtx = buildWholePaperContext(pageCanvas, existingBlocks ?? [], heightPt);

  // Preload matched fonts BEFORE measuring rendered glyph ink height
  const uniqueFonts = new Set(
    data.blocks.map((raw) => {
      const m = matchFontByCategory(raw.fontCategory, raw.text);
      return `${m.fontFamily}|${raw.fontWeight || 400}|${Boolean(raw.italic)}`;
    }),
  );
  await Promise.all(
    Array.from(uniqueFonts).map((key) => {
      const [id, w, it] = key.split('|');
      return ensureFontLoaded(id, Number(w) || 400, it === 'true');
    }),
  );

  const blocks: TextBlock[] = data.blocks.map((raw) => {
    const [ymin, xmin, ymax, xmax] = raw.box_2d;
    let rawBox: BoundingBoxNorm;
    if (cropNorm) {
      rawBox = {
        x: cropNorm.x + (xmin / 1000) * cropNorm.w,
        y: cropNorm.y + (ymin / 1000) * cropNorm.h,
        w: Math.max(0.004, ((xmax - xmin) / 1000) * cropNorm.w),
        h: Math.max(0.004, ((ymax - ymin) / 1000) * cropNorm.h),
      };
    } else {
      rawBox = {
        x: xmin / 1000,
        y: ymin / 1000,
        w: Math.max(0.004, (xmax - xmin) / 1000),
        h: Math.max(0.004, (ymax - ymin) / 1000),
      };
    }

    // Snap outward to catch any clipped edge digits/letters (e.g. "٢٠" cut off on the left of a date!)
    const box = snapBoxToInk(pageCanvas, rawBox);
    const sampled = sampleBlockPixels(pageCanvas, box, raw.bgColor);
    const matched = matchFontByCategory(raw.fontCategory, raw.text);
    const dir = raw.direction || detectDirection(raw.text);
    const lineCount = Math.max(1, raw.text.split(/\r?\n/).length);

    // Match exact physical height, stroke weight (ink density), and digit span against real original pixels!
    const isPhoto = Boolean(data.isScannedOrPhoto || sampled.isPhotoOrScan);
    const initialWeight = Math.min(isPhoto ? 600 : 800, raw.fontWeight || 400);

    // Prefer our projection-variance pixel skew detector over LLM angle guess
    const angleDeg =
      Math.abs(sampled.detectedAngleDeg) >= 0.6
        ? sampled.detectedAngleDeg
        : Math.abs(raw.rotationDeg) >= 0.7
          ? raw.rotationDeg
          : 0;

    const calibrated = autoCalibrateStyleToOriginal(
      pageCanvas,
      box,
      raw.text,
      matched.fontFamily,
      initialWeight,
      Boolean(raw.italic),
      sampled.avgBg,
      angleDeg,
      heightPt,
      isPhoto,
    );
    const fallbackPt = estimateFontSizePt(box.h, heightPt, raw.text, lineCount);
    const fontSizePt = lineCount === 1 ? calibrated.fontSizePt : Math.min(calibrated.fontSizePt, fallbackPt);

    const opticalBlur = isPhoto
      ? Math.max(sampled.estimatedBlurPx, data.estimatedBlur * 0.35, 0.14)
      : sampled.grainStdDev > 1.8
        ? sampled.estimatedBlurPx * 0.3
        : 0;
    const opticalGrain = isPhoto
      ? Math.max(0.45, Math.min(0.85, data.estimatedGrain + 0.25))
      : sampled.grainStdDev > 1.8
        ? 0.45
        : 0;

    const style: TextStyle = {
      fontFamily: matched.fontFamily,
      fontCategory: matched.fontCategory,
      fontSizePt,
      fontWeight: calibrated.fontWeight,
      italic: Boolean(raw.italic),
      color: sampled.inkHex || raw.textColor,
      align: raw.align || (dir === 'rtl' ? 'right' : 'left'),
      direction: dir,
      letterSpacingPt: calibrated.letterSpacingPt,
      lineHeight: 1.18,
      rotationDeg: Number(angleDeg.toFixed(2)),
      opacity: sampled.inkOpacity,
      blurPx: Number(opticalBlur.toFixed(2)),
      grainStrength: Number(opticalGrain.toFixed(2)),
    };

    return {
      id: makeId('ai'),
      pageIndex,
      source: 'ai',
      originalText: raw.text,
      text: raw.text,
      box,
      originalBox: { ...box },
      offsetXPt: 0,
      offsetYPt: 0,
      eraseBackground: true,
      bgColorHint: sampled.bgHex || raw.bgColor,
      style,
      originalStyle: cloneStyle(style),
      confidence: raw.confidence ?? 0.9,
      isCustomFit: false,
      hasUnderline: sampled.hasBottomRule,
      fitMode: 'auto',
    };
  });

  const harmonizedBlocks = harmonizeBlocksWithWholePaper(blocks, pageCanvas, heightPt, {
    existingBlocks,
    preserveExplicitAlign: mode === 'full',
  });
  void wholePaperCtx;

  return {
    blocks: harmonizedBlocks,
    isScannedOrPhoto: data.isScannedOrPhoto,
    estimatedBlur: data.estimatedBlur,
    estimatedGrain: data.estimatedGrain,
    tokenUsage: data.tokenUsage,
  };
}

export function hasBlockMovedOrResized(block: TextBlock): boolean {
  const ob = block.originalBox;
  if (!ob) return false;
  return (
    Math.abs(block.box.x - ob.x) > 0.0004 ||
    Math.abs(block.box.y - ob.y) > 0.0004 ||
    Math.abs(block.box.w - ob.w) > 0.0004 ||
    Math.abs(block.box.h - ob.h) > 0.0004
  );
}

export function isBlockModified(block: TextBlock): boolean {
  if (block.source === 'manual' && !block.eraseBackground) {
    return block.text.trim().length > 0;
  }
  if (hasBlockMovedOrResized(block)) return true;
  if (block.text !== block.originalText) return true;
  if (Math.abs(block.offsetXPt) > 0.05 || Math.abs(block.offsetYPt) > 0.05) return true;
  if (
    block.erasePad &&
    (block.erasePad.top > 0 ||
      block.erasePad.right > 0 ||
      block.erasePad.bottom > 0 ||
      block.erasePad.left > 0)
  ) {
    return true;
  }
  const a = block.style;
  const b = block.originalStyle;
  return (
    a.fontFamily !== b.fontFamily ||
    Math.abs(a.fontSizePt - b.fontSizePt) > 0.05 ||
    a.fontWeight !== b.fontWeight ||
    a.italic !== b.italic ||
    a.color.toLowerCase() !== b.color.toLowerCase() ||
    a.align !== b.align ||
    a.direction !== b.direction ||
    Math.abs(a.letterSpacingPt - b.letterSpacingPt) > 0.05 ||
    Math.abs(a.opacity - b.opacity) > 0.01 ||
    Math.abs(a.blurPx - b.blurPx) > 0.02 ||
    Math.abs(a.grainStrength - b.grainStrength) > 0.02 ||
    Math.abs(a.rotationDeg - b.rotationDeg) > 0.15
  );
}

export function getPageEditCount(page: PageState): number {
  return page.blocks.filter(isBlockModified).length + (page.brushStrokes?.length ?? 0);
}

function boxesSignificantlyOverlap(a: BoundingBoxNorm, b: BoundingBoxNorm): boolean {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const iw = x2 - x1;
  const ih = y2 - y1;
  if (iw <= 0 || ih <= 0) return false;
  const inter = iw * ih;
  const areaA = Math.max(1e-9, a.w * a.h);
  const areaB = Math.max(1e-9, b.w * b.h);
  const union = areaA + areaB - inter;
  const minArea = Math.min(areaA, areaB);
  return inter / union >= 0.28 || inter / minArea >= 0.42;
}

/**
 * Merges newly scanned blocks into existing page blocks while strictly preserving
 * every user-edited or manually-added block and skipping overlapping incoming duplicates.
 */
export function mergeScannedBlocksPreservingEdits(
  existing: TextBlock[],
  incoming: TextBlock[],
): { blocks: TextBlock[]; keptCount: number; addedCount: number } {
  const kept = existing.filter((b) => isBlockModified(b) || b.source === 'manual');
  if (kept.length === 0) {
    return { blocks: incoming, keptCount: 0, addedCount: incoming.length };
  }
  const added = incoming.filter(
    (inc) =>
      !kept.some(
        (k) =>
          boxesSignificantlyOverlap(k.box, inc.box) ||
          (k.originalBox ? boxesSignificantlyOverlap(k.originalBox, inc.box) : false),
      ),
  );
  return {
    blocks: [...kept, ...added],
    keptCount: kept.length,
    addedCount: added.length,
  };
}

/**
 * Exports the edited PDF using lossless surgical patch stamping:
 * - Untouched pages stay 100% original vector PDF bytes.
 * - Untouched regions on edited pages stay 100% original vector PDF graphics & text.
 * - ONLY edited blocks and brush strokes are stamped with ultra-high-DPI patches.
 */
export async function exportEditedPdf(
  session: LoadedPdfSession,
  pages: PageState[],
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(session.originalBytes, {
    ignoreEncryption: true,
    updateMetadata: false,
  });

  const pdfPages = pdfDoc.getPages();

  for (let i = 0; i < pages.length; i++) {
    const pageState = pages[i];
    const modifiedBlocks = pageState.blocks.filter(isBlockModified);
    const strokes = pageState.brushStrokes ?? [];
    if (modifiedBlocks.length === 0 && strokes.length === 0) continue;

    // Ensure high-res base canvas is available for pixel sampling
    let pageCanvas = session.pageCanvases.get(i);
    if (!pageCanvas) {
      const rendered = await renderPageToCanvas(session, i);
      pageCanvas = rendered.canvas;
    }

    // Ensure all fonts used by edited blocks are loaded before crisp export rendering
    await Promise.all(
      modifiedBlocks.map((b) => ensureFontLoaded(b.style.fontFamily, b.style.fontWeight, b.style.italic)),
    );

    const pdfPage = pdfPages[i];
    if (!pdfPage) continue;

    const { width: pdfW, height: pdfH } = pdfPage.getSize();
    const rot = ((pdfPage.getRotation().angle % 360) + 360) % 360;

    if (rot === 0) {
      // Helper to stamp a tight transparent PNG patch onto the vector page
      const stampPatch = async (patch: { canvas: HTMLCanvasElement; normX: number; normY: number; normW: number; normH: number }) => {
        const pngDataUrl = patch.canvas.toDataURL('image/png');
        const pngBytes = dataUrlToUint8Array(pngDataUrl);
        const embeddedImage = await pdfDoc.embedPng(pngBytes);
        pdfPage.drawImage(embeddedImage, {
          x: patch.normX * pdfW,
          y: pdfH - (patch.normY + patch.normH) * pdfH,
          width: patch.normW * pdfW,
          height: patch.normH * pdfH,
        });
      };

      // 1. Brush strokes below edited text
      for (const stroke of strokes) {
        if (stroke.layer !== 'below') continue;
        const patch = renderSingleBrushStrokePatch(stroke, pageCanvas.width, pageCanvas.height, pageState.widthPt);
        if (patch) await stampPatch(patch);
      }

      // 2a. First erase original positions of any blocks that were moved/resized
      for (const block of modifiedBlocks) {
        if (!hasBlockMovedOrResized(block) || !block.eraseBackground) continue;
        const erasePatch = renderOriginalBoxErasePatch(pageCanvas, block, pageState.heightPt);
        if (erasePatch) await stampPatch(erasePatch);
      }

      // 2b. Lossless vector surgical patching directly on the native PDF page!
      for (const block of modifiedBlocks) {
        const moved = hasBlockMovedOrResized(block);
        const patch = renderEditedBlockPatch(pageCanvas, block, pageState.heightPt, 2.5, {
          transparentBackground: moved,
          otherBlocks: pageState.blocks,
        });
        await stampPatch(patch);
      }

      // 3. Brush strokes above edited text
      for (const stroke of strokes) {
        if (stroke.layer !== 'above') continue;
        const patch = renderSingleBrushStrokePatch(stroke, pageCanvas.width, pageCanvas.height, pageState.widthPt);
        if (patch) await stampPatch(patch);
      }
    } else {
      // For rotated source PDFs (90/180/270), composite edited patches cleanly on a high-res visual canvas
      // and replace only that page so orientation always matches what the user saw on screen.
      const composite = document.createElement('canvas');
      composite.width = pageCanvas.width;
      composite.height = pageCanvas.height;
      const cctx = composite.getContext('2d')!;
      cctx.drawImage(pageCanvas, 0, 0);

      renderBrushStrokesToCanvas(cctx, strokes, composite.width, composite.height, pageState.widthPt, 'below');

      for (const block of modifiedBlocks) {
        if (!hasBlockMovedOrResized(block) || !block.eraseBackground) continue;
        const erasePatch = renderOriginalBoxErasePatch(pageCanvas, block, pageState.heightPt);
        if (erasePatch) {
          cctx.drawImage(
            erasePatch.canvas,
            erasePatch.normX * composite.width,
            erasePatch.normY * composite.height,
            erasePatch.normW * composite.width,
            erasePatch.normH * composite.height,
          );
        }
      }

      for (const block of modifiedBlocks) {
        const moved = hasBlockMovedOrResized(block);
        const patch = renderEditedBlockPatch(pageCanvas, block, pageState.heightPt, 2.0, {
          transparentBackground: moved,
          otherBlocks: pageState.blocks,
        });
        cctx.drawImage(
          patch.canvas,
          patch.normX * composite.width,
          patch.normY * composite.height,
          patch.normW * composite.width,
          patch.normH * composite.height,
        );
      }

      renderBrushStrokesToCanvas(cctx, strokes, composite.width, composite.height, pageState.widthPt, 'above');

      const jpgBytes = dataUrlToUint8Array(composite.toDataURL('image/jpeg', 0.96));
      const embedded = await pdfDoc.embedJpg(jpgBytes);
      pdfDoc.removePage(i);
      const newPage = pdfDoc.insertPage(i, [pageState.widthPt, pageState.heightPt]);
      newPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: pageState.widthPt,
        height: pageState.heightPt,
      });
    }
  }

  return await pdfDoc.save();
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function triggerPdfDownload(bytes: Uint8Array, originalFileName: string) {
  const base = originalFileName.replace(/\.pdf$/i, '') || 'document';
  const outName = `${base}-edited.pdf`;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = outName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export interface ExportReviewItem {
  id: string;
  pageIndex: number;
  kind: 'block' | 'brush';
  blockId?: string;
  changeLabels: string[];
  originalText: string;
  newText: string;
  strokeCount?: number;
  beforeDataUrl: string;
  afterDataUrl: string;
}

/**
 * Generates high-clarity before & after visual comparisons for EVERY changed item
 * (edited text, moved/resized blocks, style edits, manual additions, and brush strokes)
 * so the user can review and confirm everything before downloading the PDF.
 */
export async function buildExportReviewItems(
  session: LoadedPdfSession,
  pages: PageState[],
): Promise<ExportReviewItem[]> {
  const items: ExportReviewItem[] = [];

  for (let i = 0; i < pages.length; i++) {
    const pageState = pages[i];
    const modifiedBlocks = pageState.blocks.filter(isBlockModified);
    const strokes = pageState.brushStrokes ?? [];
    if (modifiedBlocks.length === 0 && strokes.length === 0) continue;

    let pageCanvas = session.pageCanvases.get(i);
    if (!pageCanvas) {
      const rendered = await renderPageToCanvas(session, i);
      pageCanvas = rendered.canvas;
    }

    await Promise.all(
      modifiedBlocks.map((b) =>
        ensureFontLoaded(b.style.fontFamily, b.style.fontWeight, b.style.italic),
      ),
    );

    const afterComposite = renderPageAfterCompositeCanvas(
      pageCanvas,
      modifiedBlocks,
      pageState.heightPt,
      strokes,
      pageState.widthPt,
      pageState.blocks,
    );

    for (const block of modifiedBlocks) {
      const moved = hasBlockMovedOrResized(block);
      const ob = block.originalBox ?? block.box;
      const minX = Math.max(0, Math.min(ob.x, block.box.x));
      const minY = Math.max(0, Math.min(ob.y, block.box.y));
      const maxX = Math.min(1, Math.max(ob.x + ob.w, block.box.x + block.box.w));
      const maxY = Math.min(1, Math.max(ob.y + ob.h, block.box.y + block.box.h));

      const unionBox: BoundingBoxNorm = {
        x: minX,
        y: minY,
        w: Math.max(0.01, maxX - minX),
        h: Math.max(0.01, maxY - minY),
      };

      const labels: string[] = [];
      if (block.source === 'manual') {
        labels.push('إضافة نص');
      } else if (block.text !== block.originalText) {
        labels.push('تعديل نص');
      }
      if (moved) {
        labels.push('نقل / تحجيم');
      }
      const styleChanged =
        block.style.fontFamily !== block.originalStyle.fontFamily ||
        Math.abs(block.style.fontSizePt - block.originalStyle.fontSizePt) > 0.05 ||
        block.style.fontWeight !== block.originalStyle.fontWeight ||
        block.style.italic !== block.originalStyle.italic ||
        block.style.color.toLowerCase() !== block.originalStyle.color.toLowerCase() ||
        block.style.align !== block.originalStyle.align;
      if (styleChanged && labels.length === 0) {
        labels.push('تعديل تنسيق');
      } else if (styleChanged) {
        labels.push('تنسيق');
      }
      if (labels.length === 0) {
        labels.push('ضبط الموضع');
      }

      const { beforeDataUrl, afterDataUrl } = captureRegionComparisonPair(
        pageCanvas,
        afterComposite,
        unionBox,
      );

      items.push({
        id: `blk_${block.id}`,
        pageIndex: i,
        kind: 'block',
        blockId: block.id,
        changeLabels: labels,
        originalText: block.source === 'manual' ? '' : block.originalText,
        newText: block.text,
        beforeDataUrl,
        afterDataUrl,
      });
    }

    if (strokes.length > 0) {
      let minX = 1;
      let minY = 1;
      let maxX = 0;
      let maxY = 0;
      for (const s of strokes) {
        for (const p of s.points) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
      const strokeBox: BoundingBoxNorm = {
        x: Math.max(0, minX),
        y: Math.max(0, minY),
        w: Math.max(0.04, Math.min(1, maxX) - Math.max(0, minX)),
        h: Math.max(0.03, Math.min(1, maxY) - Math.max(0, minY)),
      };
      const { beforeDataUrl, afterDataUrl } = captureRegionComparisonPair(
        pageCanvas,
        afterComposite,
        strokeBox,
        0.04,
        0.035,
      );
      items.push({
        id: `brush_p_${i}`,
        pageIndex: i,
        kind: 'brush',
        changeLabels: ['فرشاة المسح'],
        originalText: '',
        newText: '',
        strokeCount: strokes.length,
        beforeDataUrl,
        afterDataUrl,
      });
    }
  }

  return items;
}
