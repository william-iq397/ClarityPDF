import type { BoundingBoxNorm, FontCategory, TextBlock, TextStyle } from '../types/pdf';
import {
  containsArabic,
  containsArabicLetters,
  detectDirection,
  ensureFontLoaded,
  matchFontByCategory,
} from './fonts';
import {
  autoCalibrateStyleToOriginal,
  sampleBlockPixels,
  snapBoxToInk,
} from './imageForensics';

function makeLocalId(): string {
  return `loc_${Math.random().toString(36).slice(2, 10)}`;
}

function estimateFontSizePt(boxHNorm: number, pageHeightPt: number, text: string, linesCount = 1): number {
  const lineH = (boxHNorm * pageHeightPt) / Math.max(1, linesCount);
  const factor = containsArabic(text) ? 0.68 : 0.78;
  return Math.max(5.5, Math.min(120, Number((lineH * factor).toFixed(1))));
}

function inferFontCategory(text: string, isPhoto: boolean): FontCategory {
  if (containsArabicLetters(text)) {
    return isPhoto ? 'arabic_naskh' : 'arabic_sans';
  }
  if (/^[\d\s.,/:+-]+$/.test(text.trim())) {
    return containsArabic(text) ? 'arabic_naskh' : 'sans';
  }
  return 'sans';
}

interface WordToken {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  conf: number;
}

/**
 * Splits a Tesseract line into separate editable segments whenever a wide column gap
 * separates a label from its value (e.g. "التاريخ :" vs "٢٠٢٤/١٢/٨").
 * Pure function — unit-testable without DOM.
 */
export function splitLineWordsIntoSegments(words: WordToken[]): Array<{
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
}> {
  const clean = words
    .map((w) => ({ ...w, text: w.text.trim() }))
    .filter((w) => w.text.length > 0 && w.x1 > w.x0 && w.y1 > w.y0);

  if (clean.length === 0) return [];

  // Order left-to-right geometrically to detect physical whitespace column gaps
  const geomSorted = [...clean].sort((a, b) => a.x0 - b.x0);
  const avgH =
    geomSorted.reduce((s, w) => s + Math.max(4, w.y1 - w.y0), 0) / geomSorted.length;
  const gapThresh = Math.max(14, avgH * 1.35);

  const clusters: WordToken[][] = [[geomSorted[0]]];
  for (let i = 1; i < geomSorted.length; i++) {
    const prevCluster = clusters[clusters.length - 1];
    const prevRight = Math.max(...prevCluster.map((w) => w.x1));
    const curr = geomSorted[i];
    if (curr.x0 - prevRight > gapThresh) {
      clusters.push([curr]);
    } else {
      prevCluster.push(curr);
    }
  }

  // Merge isolated short punctuation clusters (e.g. ":" or "：") back into their nearest text cluster
  const mergedClusters: WordToken[][] = [];
  const isPureShortPunct = (cluster: WordToken[]) => {
    const t = cluster.map((w) => w.text).join('').trim();
    return /^[^\p{L}\p{N}]+$/u.test(t) && t.length <= 2;
  };
  for (let i = 0; i < clusters.length; i++) {
    const curr = clusters[i];
    if (isPureShortPunct(curr) && mergedClusters.length > 0) {
      const prev = mergedClusters[mergedClusters.length - 1];
      const prevRight = Math.max(...prev.map((w) => w.x1));
      const currLeft = Math.min(...curr.map((w) => w.x0));
      if (currLeft - prevRight <= avgH * 3.5) {
        prev.push(...curr);
        continue;
      }
    }
    if (
      mergedClusters.length > 0 &&
      isPureShortPunct(mergedClusters[mergedClusters.length - 1])
    ) {
      const prev = mergedClusters[mergedClusters.length - 1];
      const prevRight = Math.max(...prev.map((w) => w.x1));
      const currLeft = Math.min(...curr.map((w) => w.x0));
      if (currLeft - prevRight <= avgH * 3.5) {
        curr.unshift(...prev);
        mergedClusters[mergedClusters.length - 1] = curr;
        continue;
      }
    }
    mergedClusters.push(curr);
  }

  return mergedClusters.map((cluster) => {
    const joinedText = cluster.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
    // If cluster is predominantly Arabic RTL, Tesseract's logical word order within line was RTL,
    // so sort RTL clusters right-to-left when joining words so Arabic reading order stays exact.
    const hasAr = containsArabicLetters(joinedText);
    const orderedWords = hasAr
      ? [...cluster].sort((a, b) => b.x1 - a.x1)
      : [...cluster].sort((a, b) => a.x0 - b.x0);

    const text = orderedWords.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim();
    const x0 = Math.min(...cluster.map((w) => w.x0));
    const y0 = Math.min(...cluster.map((w) => w.y0));
    const x1 = Math.max(...cluster.map((w) => w.x1));
    const y1 = Math.max(...cluster.map((w) => w.y1));
    const avgConf = cluster.reduce((s, w) => s + w.conf, 0) / cluster.length;

    return {
      text,
      x0,
      y0,
      x1,
      y1,
      confidence: Math.max(0.4, Math.min(0.98, avgConf / 100)),
    };
  });
}

export function stripBidiControlChars(text: string): string {
  return text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Smoothly normalizes tinted/shadowed receipt paper pixels locally to white (#ffffff)
 * using linear background division without hard binary cliffs that distort Arabic dots/strokes.
 */
function normalizePaperToWhiteInPlace(data: Uint8ClampedArray, width: number, height: number): void {
  const cellSize = 40;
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
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const i = (y * width + x) * 4;
          const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          samples.push(lum);
        }
      }
      samples.sort((a, b) => a - b);
      const idx = Math.min(samples.length - 1, Math.floor(samples.length * 0.85));
      cellBg[r * cols + c] = samples.length > 0 ? Math.max(85, samples[idx]) : 255;
    }
  }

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
      const localBg = bgTop * (1 - ty) + bgBot * ty;

      const i = (y * width + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      // Smooth illumination division preserves anti-aliased dots/colons and thin Arabic strokes
      const norm = (lum / Math.max(85, localBg)) * 255;
      const out = norm >= 232 ? 255 : Math.max(0, Math.min(255, Math.round(norm * 0.96)));
      data[i] = out;
      data[i + 1] = out;
      data[i + 2] = out;
    }
  }
}

/**
 * Prepares a clean canvas for Tesseract OCR without over-upscaling readable Arabic text.
 * White padding is applied AFTER paper normalization so borders never create yellow-to-white edge artifacts.
 */
function prepareCanvasForLocalOcr(
  source: HTMLCanvasElement,
  scaleFactor = 1,
  maxLongSide = 2400,
  padPx = 0,
): {
  canvas: HTMLCanvasElement;
  scaleX: number;
  scaleY: number;
  padPx: number;
} {
  const longSide = Math.max(source.width, source.height, 1);
  let scale = Math.max(0.5, scaleFactor);
  if (longSide * scale > maxLongSide) {
    scale = maxLongSide / longSide;
  }

  const innerW = Math.max(12, Math.round(source.width * scale));
  const innerH = Math.max(12, Math.round(source.height * scale));

  // Step 1: Render and normalize the source region itself cleanly
  const work = document.createElement('canvas');
  work.width = innerW;
  work.height = innerH;
  const wctx = work.getContext('2d', { alpha: false })!;
  wctx.imageSmoothingEnabled = true;
  wctx.imageSmoothingQuality = 'high';
  wctx.drawImage(source, 0, 0, innerW, innerH);

  const img = wctx.getImageData(0, 0, innerW, innerH);
  normalizePaperToWhiteInPlace(img.data, innerW, innerH);
  wctx.putImageData(img, 0, 0);

  if (padPx <= 0) {
    return {
      canvas: work,
      scaleX: innerW / source.width,
      scaleY: innerH / source.height,
      padPx: 0,
    };
  }

  // Step 2: Add pure white padding AFTER paper normalization (zero edge seam)
  const outW = innerW + padPx * 2;
  const outH = innerH + padPx * 2;
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const octx = out.getContext('2d', { alpha: false })!;
  octx.fillStyle = '#ffffff';
  octx.fillRect(0, 0, outW, outH);
  octx.drawImage(work, padPx, padPx);

  return {
    canvas: out,
    scaleX: innerW / source.width,
    scaleY: innerH / source.height,
    padPx,
  };
}

let cachedWorkerPromise: Promise<any> | null = null;
let lastProgressCb: ((pct: number) => void) | null = null;

async function getTesseractWorker(onProgress?: (pct: number) => void) {
  lastProgressCb = onProgress ?? null;
  if (!cachedWorkerPromise) {
    cachedWorkerPromise = (async () => {
      const Tesseract = await import('tesseract.js');
      const logger = (m: any) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          lastProgressCb?.(Math.max(5, Math.min(96, Math.round(m.progress * 100))));
        }
      };

      let worker: any;
      try {
        worker = await Tesseract.createWorker(['ara', 'eng'], Tesseract.OEM.LSTM_ONLY, {
          langPath: 'https://tessdata.projectnaptha.com/4.0.0_best',
          logger,
        });
      } catch {
        worker = await Tesseract.createWorker(['ara', 'eng'], Tesseract.OEM.LSTM_ONLY, {
          logger,
        });
      }

      await worker.setParameters({
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      return worker;
    })().catch((err) => {
      cachedWorkerPromise = null;
      throw err;
    });
  }
  return cachedWorkerPromise;
}

/**
 * 100% Free, Zero-AI local visual OCR powered by Tesseract.js (WebAssembly) + ClarityPDF pixel forensics.
 */
export async function analyzePageLocally(
  pageCanvas: HTMLCanvasElement,
  pageIndex: number,
  heightPt: number,
  cropNorm?: BoundingBoxNorm,
  signal?: AbortSignal,
  onProgress?: (pct: number) => void,
): Promise<{
  blocks: TextBlock[];
  isScannedOrPhoto: boolean;
  estimatedBlur: number;
  estimatedGrain: number;
}> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  let targetCanvas = pageCanvas;
  if (cropNorm) {
    const sx = Math.max(0, Math.floor(cropNorm.x * pageCanvas.width));
    const sy = Math.max(0, Math.floor(cropNorm.y * pageCanvas.height));
    const sw = Math.max(8, Math.min(pageCanvas.width - sx, Math.ceil(cropNorm.w * pageCanvas.width)));
    const sh = Math.max(8, Math.min(pageCanvas.height - sy, Math.ceil(cropNorm.h * pageCanvas.height)));
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    cropCanvas.getContext('2d')!.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    targetCanvas = cropCanvas;
  }

  // Keep natural 1.0x scale when text height is already in Tesseract's 28-55px sweet spot
  const naturalScale = cropNorm
    ? targetCanvas.height < 24
      ? Math.min(1.6, 32 / Math.max(8, targetCanvas.height))
      : 1.0
    : Math.max(pageCanvas.width, pageCanvas.height) < 1200
      ? Math.min(1.3, 1400 / Math.max(1, pageCanvas.width, pageCanvas.height))
      : 1.0;

  const prep = prepareCanvasForLocalOcr(
    targetCanvas,
    naturalScale,
    2400,
    cropNorm ? 16 : 8,
  );

  onProgress?.(5);
  const worker = await getTesseractWorker(onProgress);

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const abortPromise = signal
    ? new Promise<never>((_, reject) => {
        const onAbort = () => {
          const p = cachedWorkerPromise;
          cachedWorkerPromise = null;
          if (p) {
            void p.then((w) => w.terminate().catch(() => {}));
          }
          reject(new DOMException('Aborted', 'AbortError'));
        };
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      })
    : null;

  const Tesseract = await import('tesseract.js');
  const isLikelySingleLineCrop = Boolean(
    cropNorm && (targetCanvas.height <= 64 || targetCanvas.width / Math.max(1, targetCanvas.height) >= 2.2),
  );
  await worker.setParameters({
    tessedit_pageseg_mode: cropNorm
      ? isLikelySingleLineCrop
        ? Tesseract.PSM.SINGLE_LINE
        : Tesseract.PSM.SINGLE_BLOCK
      : Tesseract.PSM.AUTO,
    preserve_interword_spaces: '1',
    user_defined_dpi: '300',
  });

  const recognitionPromise = worker.recognize(
    prep.canvas,
    {},
    { blocks: true, text: true },
  );

  let result = abortPromise
    ? await Promise.race([recognitionPromise, abortPromise])
    : await recognitionPromise;

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  // If a single-line region crop got weak confidence or empty text, retry with SINGLE_BLOCK on 1.15x
  if (
    cropNorm &&
    (!String(result?.data?.text || '').trim() || Number(result?.data?.confidence || 0) < 72)
  ) {
    const altPrep = prepareCanvasForLocalOcr(targetCanvas, 1.15, 2400, 16);
    await worker.setParameters({
      tessedit_pageseg_mode: isLikelySingleLineCrop ? Tesseract.PSM.SINGLE_BLOCK : Tesseract.PSM.SINGLE_LINE,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });
    const altPromise = worker.recognize(altPrep.canvas, {}, { blocks: true, text: true });
    const altResult = abortPromise ? await Promise.race([altPromise, abortPromise]) : await altPromise;
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const altText = String(altResult?.data?.text || '').trim();
    const curText = String(result?.data?.text || '').trim();
    if (
      altText &&
      (!curText || Number(altResult?.data?.confidence || 0) > Number(result?.data?.confidence || 0) + 3)
    ) {
      result = altResult;
      prep.canvas = altPrep.canvas;
      prep.scaleX = altPrep.scaleX;
      prep.scaleY = altPrep.scaleY;
      prep.padPx = altPrep.padPx;
    }
  }

  onProgress?.(94);

  const rawSegments: Array<{
    text: string;
    box: BoundingBoxNorm;
    confidence: number;
    angleDeg: number;
  }> = [];

  const blocksList = Array.isArray(result?.data?.blocks) ? result.data.blocks : [];
  for (const blk of blocksList) {
    const paragraphs = Array.isArray(blk?.paragraphs) ? blk.paragraphs : [];
    for (const para of paragraphs) {
      const lines = Array.isArray(para?.lines) ? para.lines : [];
      for (const line of lines) {
        const words: WordToken[] = Array.isArray(line?.words)
          ? line.words.map((w: any) => ({
              text: String(w?.text || ''),
              x0: Number(w?.bbox?.x0 || 0),
              y0: Number(w?.bbox?.y0 || 0),
              x1: Number(w?.bbox?.x1 || 0),
              y1: Number(w?.bbox?.y1 || 0),
              conf: Number(w?.confidence || 0),
            }))
          : [];

        const segments = splitLineWordsIntoSegments(words);
        const lineTextFallback = String(line?.text || '').trim();
        const items =
          segments.length > 0
            ? segments
            : lineTextFallback && line?.bbox
              ? [
                  {
                    text: lineTextFallback,
                    x0: Number(line.bbox.x0 || 0),
                    y0: Number(line.bbox.y0 || 0),
                    x1: Number(line.bbox.x1 || 0),
                    y1: Number(line.bbox.y1 || 0),
                    confidence: Math.max(0.4, Number(line.confidence || 70) / 100),
                  },
                ]
              : [];

        const baseline = line?.baseline;
        let lineAngle = 0;
        if (baseline && baseline.x1 !== baseline.x0) {
          const deg = (Math.atan2(baseline.y1 - baseline.y0, baseline.x1 - baseline.x0) * 180) / Math.PI;
          if (Math.abs(deg) >= 0.7 && Math.abs(deg) <= 15) {
            lineAngle = deg;
          }
        }

        for (const seg of items) {
          const cleanText = stripBidiControlChars(seg.text);
          // Skip noise artifacts (<1 char or gibberish 1-symbol punctuation)
          if (!cleanText || (/^[^\p{L}\p{N}]+$/u.test(cleanText) && cleanText.length <= 2)) continue;
          if (seg.confidence < 0.25 && cleanText.length <= 2) continue;

          const innerW = Math.max(1, prep.canvas.width - prep.padPx * 2);
          const innerH = Math.max(1, prep.canvas.height - prep.padPx * 2);
          const normLocalX = Math.max(0, Math.min(1, (seg.x0 - prep.padPx) / innerW));
          const normLocalY = Math.max(0, Math.min(1, (seg.y0 - prep.padPx) / innerH));
          const normLocalW = Math.max(0.005, Math.min(1 - normLocalX, (seg.x1 - seg.x0) / innerW));
          const normLocalH = Math.max(0.006, Math.min(1 - normLocalY, (seg.y1 - seg.y0) / innerH));

          const fullBox: BoundingBoxNorm = cropNorm
            ? {
                x: cropNorm.x + normLocalX * cropNorm.w,
                y: cropNorm.y + normLocalY * cropNorm.h,
                w: Math.max(0.004, normLocalW * cropNorm.w),
                h: Math.max(0.004, normLocalH * cropNorm.h),
              }
            : {
                x: normLocalX,
                y: normLocalY,
                w: normLocalW,
                h: normLocalH,
              };

          rawSegments.push({
            text: cleanText,
            box: fullBox,
            confidence: seg.confidence,
            angleDeg: lineAngle,
          });
        }
      }
    }
  }

  // Pass 2: Safe single-line refinement ONLY for full-page weak/tiny lines (never overwrite clean region reads)
  const refineIndices = cropNorm
    ? []
    : rawSegments
        .map((seg, idx) => ({ seg, idx }))
        .filter(
          ({ seg }) =>
            seg.box.h * pageCanvas.height < 42 &&
            (seg.confidence < 0.78 || /[\d٠-٩/]/.test(seg.text)),
        )
        .slice(0, 14);

  if (refineIndices.length > 0 && !signal?.aborted) {
    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });

    for (const { seg } of refineIndices) {
      if (signal?.aborted) break;
      const padX = Math.max(6, Math.round(seg.box.h * pageCanvas.height * 0.3));
      const padY = Math.max(4, Math.round(seg.box.h * pageCanvas.height * 0.2));
      const sx = Math.max(0, Math.floor(seg.box.x * pageCanvas.width) - padX);
      const sy = Math.max(0, Math.floor(seg.box.y * pageCanvas.height) - padY);
      const sw = Math.max(10, Math.min(pageCanvas.width - sx, Math.ceil(seg.box.w * pageCanvas.width) + padX * 2));
      const sh = Math.max(10, Math.min(pageCanvas.height - sy, Math.ceil(seg.box.h * pageCanvas.height) + padY * 2));

      const sub = document.createElement('canvas');
      sub.width = sw;
      sub.height = sh;
      sub.getContext('2d')!.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

      const lineScale = sh < 24 ? Math.min(1.5, 32 / Math.max(8, sh)) : 1.0;
      const subPrep = prepareCanvasForLocalOcr(sub, lineScale, 1400, 16);
      try {
        const refRes = await worker.recognize(subPrep.canvas, {}, { text: true });
        const refinedText = stripBidiControlChars(String(refRes?.data?.text || ''));
        const refinedConf = Number(refRes?.data?.confidence || 0) / 100;
        if (refinedText && refinedConf >= seg.confidence + 0.06) {
          seg.text = refinedText;
          seg.confidence = refinedConf;
        }
      } catch {
        // Keep Pass-1 segment text cleanly on single-line failure
      }
    }
  }

  onProgress?.(100);

  // Preload likely fonts before calibrating heights against original pixels
  await Promise.all([
    ensureFontLoaded('noto-naskh-arabic', 400),
    ensureFontLoaded('noto-naskh-arabic', 500),
    ensureFontLoaded('noto-sans-arabic', 400),
    ensureFontLoaded('dm-sans', 400),
  ]);

  let scanVotes = 0;
  let blurSum = 0;
  let grainSum = 0;

  const blocks: TextBlock[] = rawSegments.map((seg) => {
    const box = snapBoxToInk(pageCanvas, seg.box);
    const sampled = sampleBlockPixels(pageCanvas, box);
    const isPhoto = sampled.isPhotoOrScan;
    if (isPhoto) scanVotes++;
    blurSum += sampled.estimatedBlurPx;
    grainSum += sampled.grainStdDev;

    const category = inferFontCategory(seg.text, isPhoto);
    const matched = matchFontByCategory(category, seg.text);
    const dir = detectDirection(seg.text);

    const angleDeg =
      Math.abs(sampled.detectedAngleDeg) >= 0.6
        ? sampled.detectedAngleDeg
        : Math.abs(seg.angleDeg) >= 0.7
          ? seg.angleDeg
          : 0;

    const calibrated = autoCalibrateStyleToOriginal(
      pageCanvas,
      box,
      seg.text,
      matched.fontFamily,
      400,
      false,
      sampled.avgBg,
      angleDeg,
      heightPt,
      isPhoto,
    );

    const fallbackPt = estimateFontSizePt(box.h, heightPt, seg.text, 1);
    const fontSizePt = Math.min(calibrated.fontSizePt, Math.max(fallbackPt * 1.15, calibrated.fontSizePt));

    const opticalBlur = isPhoto
      ? Math.max(sampled.estimatedBlurPx, 0.14)
      : sampled.grainStdDev > 1.8
        ? sampled.estimatedBlurPx * 0.3
        : 0;
    const opticalGrain = isPhoto
      ? Math.max(0.45, Math.min(0.85, sampled.grainStdDev / 10))
      : sampled.grainStdDev > 1.8
        ? 0.45
        : 0;

    const style: TextStyle = {
      fontFamily: matched.fontFamily,
      fontCategory: matched.fontCategory,
      fontSizePt,
      fontWeight: calibrated.fontWeight,
      italic: false,
      color: sampled.inkHex,
      align: dir === 'rtl' ? 'right' : 'left',
      direction: dir,
      letterSpacingPt: calibrated.letterSpacingPt,
      lineHeight: 1.18,
      rotationDeg: Number(angleDeg.toFixed(2)),
      opacity: sampled.inkOpacity,
      blurPx: Number(opticalBlur.toFixed(2)),
      grainStrength: Number(opticalGrain.toFixed(2)),
    };

    return {
      id: makeLocalId(),
      pageIndex,
      source: 'ai',
      originalText: seg.text,
      text: seg.text,
      box,
      originalBox: { ...box },
      offsetXPt: 0,
      offsetYPt: 0,
      eraseBackground: true,
      bgColorHint: sampled.bgHex,
      style,
      originalStyle: { ...style },
      confidence: seg.confidence,
      isCustomFit: false,
      hasUnderline: sampled.hasBottomRule,
      fitMode: 'auto',
    };
  });

  const count = Math.max(1, blocks.length);
  return {
    blocks,
    isScannedOrPhoto: scanVotes >= Math.ceil(blocks.length * 0.35),
    estimatedBlur: Number(Math.min(1, blurSum / count).toFixed(2)),
    estimatedGrain: Number(Math.min(1, grainSum / count / 12).toFixed(2)),
  };
}
