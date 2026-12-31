import type { BoundingBoxNorm, FontCategory, TextBlock, TextStyle } from '../types/pdf';
import {
  containsArabic,
  containsArabicLetters,
  detectDirection,
  ensureFontLoaded,
} from './fonts';
import {
  autoCalibrateStyleToOriginal,
  sampleBlockPixels,
  snapBoxToInk,
} from './imageForensics';
import {
  buildWholePaperContext,
  detectEnclosingContainerNorm,
  harmonizeBlocksWithWholePaper,
  inferAlignmentFromGeometry,
  resolveFontWithWholePaper,
} from './wholePaperContext';
import {
  doesPaperPreferArabicIndicDigits,
  isWesternDigitString,
  looksLikeCorruptedNumericOcr,
  recognizeNumericCanvas,
} from './arabicIndicDigitRecognizer';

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
    const prevLast = prevCluster[prevCluster.length - 1];
    const prevRight = Math.max(...prevCluster.map((w) => w.x1));
    const curr = geomSorted[i];
    const gap = curr.x0 - prevRight;

    // Only split across ":" when there is an explicit wide column/form gap (never split normal spaced "التاريخ : ٢٠٢٦/١٢/١")
    const prevIsNumericOnly =
      /^[\d\u0660-\u0669/.\-,]+$/.test(prevLast.text) && prevLast.text.length >= 2;
    const currStartsWithColonOrLabel =
      curr.text.startsWith(':') ||
      curr.text.startsWith('：') ||
      containsArabicLetters(curr.text);
    const prevEndsWithColon =
      prevLast.text.endsWith(':') || prevLast.text.endsWith('：');
    const currIsNumericOnly =
      /^[\d\u0660-\u0669/.\-,]+$/.test(curr.text) && curr.text.length >= 2;

    const colonBoundarySplit =
      gap >= Math.max(18, avgH * 0.95) &&
      ((prevIsNumericOnly && currStartsWithColonOrLabel) ||
        (prevEndsWithColon && currIsNumericOnly));

    if (gap > gapThresh || colonBoundarySplit) {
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
    // Use first-strong-letter direction for cluster base order
    const clusterHasAr = containsArabicLetters(joinedText);
    const geomLR = [...cluster].sort((a, b) => a.x0 - b.x0);
    const geomRL = [...cluster].sort((a, b) => b.x1 - a.x1);
    const firstStrong = geomRL.find(
      (w) => containsArabicLetters(w.text) || /[A-Za-z]/.test(w.text),
    );
    const isRtlCluster = firstStrong ? containsArabicLetters(firstStrong.text) : clusterHasAr;

    let orderedWords: WordToken[];
    if (!isRtlCluster) {
      orderedWords = geomLR;
    } else {
      // Group contiguous LTR tokens (English phrases + Western numbers) inside an RTL cluster
      // so "اسم الشركة : ABC Trading 2025" stays in exact logical order instead of reversing to "2025 Trading ABC"!
      const isLtrToken = (t: string): boolean => {
        if (containsArabicLetters(t)) return false;
        return /[A-Za-z0-9]/.test(t);
      };
      const runs: Array<{ isLtr: boolean; tokens: WordToken[] }> = [];
      for (const tok of geomLR) {
        const ltr = isLtrToken(tok.text);
        const last = runs[runs.length - 1];
        if (ltr && last && last.isLtr) {
          last.tokens.push(tok);
        } else {
          runs.push({ isLtr: ltr, tokens: [tok] });
        }
      }
      // Emit runs from right-to-left, keeping multi-word LTR runs left-to-right internally
      orderedWords = [];
      for (let r = runs.length - 1; r >= 0; r--) {
        orderedWords.push(...runs[r].tokens);
      }
    }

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
 * Refines contiguous non-Arabic word runs inside a mixed Arabic+numeric line (e.g. "التاريخ : ٢٠٢٦/١٢/١")
 * by cropping the exact word-run box on the original canvas and running non-cursive Arabic-Indic digit recognition.
 */
function refineMixedLineWordsWithNumeric(
  words: WordToken[],
  sourceCanvas: HTMLCanvasElement,
  prepPadPx: number,
  prepScaleX: number,
  prepScaleY: number,
  preferArabicIndic: boolean,
): WordToken[] {
  const cleanWords = words
    .map((w) => ({ ...w, text: stripBidiControlChars(w.text) }))
    .filter((w) => w.text.length > 0 && w.x1 > w.x0 && w.y1 > w.y0)
    .sort((a, b) => a.x0 - b.x0);

  if (cleanWords.length === 0) return [];
  const lineHasArabic = cleanWords.some((w) => containsArabicLetters(w.text));
  const lineHasLatinWord = cleanWords.some((w) => /^[A-Za-z]{2,}$/.test(w.text) && w.conf >= 80);
  if (!lineHasArabic && cleanWords.length <= 1) return cleanWords;

  // Locate colon index on an Arabic label line (e.g. "رقم التسجيل : ٣١١٠٧٤٧٧٦١" or "التاريخ : ننمفص")
  // Note: cleanWords is sorted left->right, so tokens LEFT of ':' are field values!
  const colonIdx = lineHasArabic
    ? cleanWords.findIndex((w) => w.text === ':' || w.text === '：')
    : -1;

  const isCandidateForNumericRefinement = (w: WordToken, idx: number): boolean => {
    const t = w.text.trim();
    if (!t || /^[:：]+$/.test(t)) return false;

    // Classic Tesseract bug: reading Arabic-Indic digits as low-confidence Arabic gibberish ("ننمفص", "افد عرلص")
    // Check non-cursive connected components when an Arabic token is low-conf OR sits in the value slot left of ':'
    if (containsArabicLetters(t)) {
      if (colonIdx > 0 && idx < colonIdx && w.conf < 84) return true;
      if (w.conf < 68 && !/^[\u0621-\u064A]{2,}$/.test(t)) return true;
      return false;
    }

    if (looksLikeCorruptedNumericOcr(t)) return true;
    // Any numeric/slash/date token on an Arabic line OR low-confidence numeric token anywhere
    if (/[\d\u0660-\u0669/]/.test(t) && (w.conf < 90 || /[\u0660-\u0669]/.test(t) || lineHasArabic)) {
      return true;
    }
    // Stray symbols or Latin hallucinations on an Arabic line
    if (lineHasArabic && /[A-Za-z"'`©®™«»|!\\~^]/.test(t) && (w.conf < 88 || (colonIdx > 0 && idx < colonIdx))) {
      return true;
    }
    return false;
  };

  const out: WordToken[] = [];
  let i = 0;
  while (i < cleanWords.length) {
    if (!isCandidateForNumericRefinement(cleanWords[i], i)) {
      out.push(cleanWords[i]);
      i++;
      continue;
    }

    let j = i;
    while (j + 1 < cleanWords.length && isCandidateForNumericRefinement(cleanWords[j + 1], j + 1)) {
      // Do not merge across huge column gaps
      const gap = cleanWords[j + 1].x0 - cleanWords[j].x1;
      const h = Math.max(8, cleanWords[j].y1 - cleanWords[j].y0);
      if (gap > Math.max(24, h * 1.4)) break;
      j++;
    }

    const run = cleanWords.slice(i, j + 1);
    const joinedRun = run.map((w) => w.text).join(' ').trim();
    const avgConf = run.reduce((s, w) => s + w.conf, 0) / run.length;
    const isCorrupted = looksLikeCorruptedNumericOcr(joinedRun);
    const hasArHallucinationCandidate = run.some((w) => containsArabicLetters(w.text));

    // Keep genuinely high-confidence real English labels/names (e.g. "No", "ID", "ABC Trading")
    const isCleanRealEnglishWord =
      /^[A-Za-z]{2,}(?:\s+[A-Za-z]{2,})*$/.test(joinedRun) &&
      avgConf >= 82 &&
      !isCorrupted;
    // On English-only lines, keep genuinely high-confidence Western IDs/dates untouched
    const isCleanWesternOnEnglishLine =
      !lineHasArabic &&
      lineHasLatinWord &&
      isWesternDigitString(joinedRun) &&
      avgConf >= 80 &&
      !isCorrupted;

    if (isCleanRealEnglishWord || isCleanWesternOnEnglishLine) {
      out.push(...run);
      i = j + 1;
      continue;
    }

    const runX0 = Math.min(...run.map((w) => w.x0));
    const runY0 = Math.min(...run.map((w) => w.y0));
    const runX1 = Math.max(...run.map((w) => w.x1));
    const runY1 = Math.max(...run.map((w) => w.y1));

    // Clamp padding tightly between neighbors so we never capture neighboring ':' or Arabic letters
    const leftPrepLimit =
      i > 0 ? Math.ceil((cleanWords[i - 1].x1 + runX0) / 2) : Math.floor(runX0 - 4);
    const rightPrepLimit =
      j + 1 < cleanWords.length
        ? Math.floor((runX1 + cleanWords[j + 1].x0) / 2)
        : Math.ceil(runX1 + 4);

    const sx = Math.max(0, Math.floor((leftPrepLimit - prepPadPx) / Math.max(0.1, prepScaleX)));
    const ex = Math.min(
      sourceCanvas.width,
      Math.ceil((rightPrepLimit - prepPadPx) / Math.max(0.1, prepScaleX)),
    );
    const sy = Math.max(
      0,
      Math.floor((runY0 - prepPadPx) / Math.max(0.1, prepScaleY)) - 3,
    );
    const ey = Math.min(
      sourceCanvas.height,
      Math.ceil((runY1 - prepPadPx) / Math.max(0.1, prepScaleY)) + 3,
    );
    const sw = ex - sx;
    const sh = ey - sy;

    if (sw >= 8 && sh >= 8) {
      const sub = document.createElement('canvas');
      sub.width = sw;
      sub.height = sh;
      sub.getContext('2d')!.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

      // Soft bias: Arabic lines softly prefer Arabic-Indic, English lines softly prefer Western —
      // dual-script 'auto' mode still compares actual visual shape evidence head-to-head!
      const lineBias = lineHasArabic ? true : lineHasLatinWord ? false : preferArabicIndic;
      const numRes = recognizeNumericCanvas(sub, lineBias, 'auto');

      if (
        numRes.isNonCursiveNumeric &&
        numRes.componentCount >= 2 &&
        numRes.text.length >= 2
      ) {
        const tessIsCleanWestern =
          isWesternDigitString(joinedRun) && avgConf >= 84 && !isCorrupted;
        const shouldReplace =
          isCorrupted ||
          hasArHallucinationCandidate ||
          (lineHasArabic && /[A-Za-z"'`©®™«»|!\\~^]/.test(joinedRun) && avgConf < 88) ||
          (numRes.usedArabicIndic && !tessIsCleanWestern && (avgConf < 86 || numRes.scriptMargin >= 0.04)) ||
          (avgConf < 78 && numRes.confidence >= 0.68);

        if (shouldReplace) {
          out.push({
            text: numRes.text,
            x0: runX0,
            y0: runY0,
            x1: runX1,
            y1: runY1,
            conf: Math.round(numRes.confidence * 100),
          });
          i = j + 1;
          continue;
        }
      }
    }

    out.push(...run);
    i = j + 1;
  }

  return out;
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
let cachedArabicWorkerPromise: Promise<any> | null = null;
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
          langPath: 'https://tessdata.projectnaptha.com/4.0.0',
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

async function getArabicOnlyTesseractWorker() {
  if (!cachedArabicWorkerPromise) {
    cachedArabicWorkerPromise = (async () => {
      const Tesseract = await import('tesseract.js');
      let worker: any;
      try {
        worker = await Tesseract.createWorker('ara', Tesseract.OEM.LSTM_ONLY, {
          langPath: 'https://tessdata.projectnaptha.com/4.0.0',
        });
      } catch {
        worker = await Tesseract.createWorker('ara', Tesseract.OEM.LSTM_ONLY, {});
      }
      await worker.setParameters({
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
      });
      return worker;
    })().catch((err) => {
      cachedArabicWorkerPromise = null;
      throw err;
    });
  }
  return cachedArabicWorkerPromise;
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
  existingBlocks?: TextBlock[],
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

  // Upscale small region crops cleanly into Tesseract LSTM's 60-72px sweet spot
  const naturalScale = cropNorm
    ? targetCanvas.height < 60
      ? Math.min(3.0, 68 / Math.max(8, targetCanvas.height))
      : 1.0
    : Math.max(pageCanvas.width, pageCanvas.height) < 1200
      ? Math.min(1.4, 1500 / Math.max(1, pageCanvas.width, pageCanvas.height))
      : 1.0;

  const preferArabicIndic = doesPaperPreferArabicIndicDigits(existingBlocks);
  const directNumericCandidate = cropNorm
    ? recognizeNumericCanvas(targetCanvas, preferArabicIndic, 'auto')
    : null;

  const prep = prepareCanvasForLocalOcr(
    targetCanvas,
    naturalScale,
    2400,
    cropNorm ? 20 : 8,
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
          const ap = cachedArabicWorkerPromise;
          cachedArabicWorkerPromise = null;
          if (ap) {
            void ap.then((w) => w.terminate().catch(() => {}));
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

  // If a single-line region crop got weak confidence, empty text, or numeric-Latin corruption,
  // retry with alternate PSM AND try Arabic-only ('ara') worker so English bias cannot corrupt Arabic text.
  const firstText = stripBidiControlChars(String(result?.data?.text || ''));
  const firstConf = Number(result?.data?.confidence || 0);
  if (
    cropNorm &&
    (!firstText || firstConf < 76 || looksLikeCorruptedNumericOcr(firstText))
  ) {
    const altPrep = prepareCanvasForLocalOcr(targetCanvas, Math.max(naturalScale, 1.35), 2400, 20);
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
    const altText = stripBidiControlChars(String(altResult?.data?.text || ''));
    const altConf = Number(altResult?.data?.confidence || 0);
    if (
      altText &&
      (!firstText ||
        (looksLikeCorruptedNumericOcr(firstText) && !looksLikeCorruptedNumericOcr(altText)) ||
        altConf > firstConf + 3)
    ) {
      result = altResult;
      prep.canvas = altPrep.canvas;
      prep.scaleX = altPrep.scaleX;
      prep.scaleY = altPrep.scaleY;
      prep.padPx = altPrep.padPx;
    }

    // Arabic-only ('ara') fallback ONLY when mixed 'ara+eng' genuinely corrupted digits/Arabic with stray Latin noise
    // (never overwrite legitimate multi-letter English words like "ABC Trading" or "No" or "INV")
    const curTextNow = stripBidiControlChars(String(result?.data?.text || ''));
    const curConfNow = Number(result?.data?.confidence || 0);
    const hasLegitEnglishWord = /\b[A-Za-z]{2,}\b/.test(curTextNow) && !looksLikeCorruptedNumericOcr(curTextNow);
    const hasLatinCorruption =
      /[A-Za-z]/.test(curTextNow) &&
      !hasLegitEnglishWord &&
      (looksLikeCorruptedNumericOcr(curTextNow) || containsArabic(curTextNow));
    if (!hasLegitEnglishWord && (curConfNow < 76 || hasLatinCorruption)) {
      try {
        const araWorker = await getArabicOnlyTesseractWorker();
        await araWorker.setParameters({
          tessedit_pageseg_mode: isLikelySingleLineCrop ? Tesseract.PSM.SINGLE_LINE : Tesseract.PSM.SINGLE_BLOCK,
          preserve_interword_spaces: '1',
          user_defined_dpi: '300',
        });
        const araPromise = araWorker.recognize(prep.canvas, {}, { blocks: true, text: true });
        const araResult = abortPromise ? await Promise.race([araPromise, abortPromise]) : await araPromise;
        const araText = stripBidiControlChars(String(araResult?.data?.text || ''));
        const araConf = Number(araResult?.data?.confidence || 0);
        if (
          araText &&
          !looksLikeCorruptedNumericOcr(araText) &&
          (hasLatinCorruption || looksLikeCorruptedNumericOcr(curTextNow) || araConf > curConfNow + 4)
        ) {
          result = araResult;
        }
      } catch {
        // Keep primary Tesseract result if Arabic-only fallback fails to load
      }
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
        const rawWords: WordToken[] = Array.isArray(line?.words)
          ? line.words.map((w: any) => ({
              text: String(w?.text || ''),
              x0: Number(w?.bbox?.x0 || 0),
              y0: Number(w?.bbox?.y0 || 0),
              x1: Number(w?.bbox?.x1 || 0),
              y1: Number(w?.bbox?.y1 || 0),
              conf: Number(w?.confidence || 0),
            }))
          : [];

        const words = refineMixedLineWordsWithNumeric(
          rawWords,
          targetCanvas,
          prep.padPx,
          prep.scaleX,
          prep.scaleY,
          preferArabicIndic,
        );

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

  // Region-crop Arabic-Indic Numeric/Date Override:
  // If Tesseract's output on a cropped region is corrupted (e.g. "7i1/17/1i" or "٠١/١") or empty/low-conf
  // while our non-cursive connected-component digit/date recognizer confidently extracted the sequence:
  if (
    cropNorm &&
    directNumericCandidate?.isNonCursiveNumeric &&
    directNumericCandidate.componentCount >= 2 &&
    directNumericCandidate.text.length >= 2
  ) {
    const combinedTessText = rawSegments.map((s) => s.text).join(' ').trim();
    const avgTessConf =
      rawSegments.length > 0
        ? rawSegments.reduce((s, r) => s + r.confidence, 0) / rawSegments.length
        : 0;
    const tessHasCleanLatinWord = /[A-Za-z]{2,}/.test(combinedTessText) && avgTessConf >= 0.78 && !looksLikeCorruptedNumericOcr(combinedTessText);
    const tessHasCleanArabicWord = containsArabicLetters(combinedTessText) && avgTessConf >= 0.74 && !/[0-9\u0660-\u0669/]/.test(combinedTessText);
    const tessIsCleanWesternDigits =
      isWesternDigitString(combinedTessText) &&
      !looksLikeCorruptedNumericOcr(combinedTessText) &&
      avgTessConf >= 0.8 &&
      combinedTessText.length >= directNumericCandidate.componentCount - 1 &&
      !directNumericCandidate.usedArabicIndic;

    if (
      !tessHasCleanLatinWord &&
      !tessHasCleanArabicWord &&
      !tessIsCleanWesternDigits &&
      (rawSegments.length === 0 ||
        looksLikeCorruptedNumericOcr(combinedTessText) ||
        (directNumericCandidate.usedArabicIndic && avgTessConf < 0.86) ||
        avgTessConf < 0.8 ||
        combinedTessText.length < directNumericCandidate.componentCount - 1)
    ) {
      rawSegments.length = 0;
      rawSegments.push({
        text: directNumericCandidate.text,
        box: snapBoxToInk(pageCanvas, cropNorm),
        confidence: directNumericCandidate.confidence,
        angleDeg: 0,
      });
    }
  }

  // Pass 2: Refine numeric/date segments (avoiding Arabic-Indic LSTM confusion) & tiny full-page lines
  const refineIndices = rawSegments
    .map((seg, idx) => ({ seg, idx }))
    .filter(({ seg }) => {
      if (looksLikeCorruptedNumericOcr(seg.text)) return true;
      if (!cropNorm && seg.box.h * pageCanvas.height < 44 && (seg.confidence < 0.82 || /[\d\u0660-\u0669/]/.test(seg.text))) {
        return true;
      }
      if (/[\d\u0660-\u0669/]/.test(seg.text) && !containsArabicLetters(seg.text) && seg.confidence < 0.88) {
        return true;
      }
      return false;
    })
    .slice(0, 18);

  if (refineIndices.length > 0 && !signal?.aborted) {
    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });

    for (const { seg } of refineIndices) {
      if (signal?.aborted) break;
      const padX = Math.max(5, Math.round(seg.box.h * pageCanvas.height * 0.25));
      const padY = Math.max(4, Math.round(seg.box.h * pageCanvas.height * 0.18));
      const sx = Math.max(0, Math.floor(seg.box.x * pageCanvas.width) - padX);
      const sy = Math.max(0, Math.floor(seg.box.y * pageCanvas.height) - padY);
      const sw = Math.max(10, Math.min(pageCanvas.width - sx, Math.ceil(seg.box.w * pageCanvas.width) + padX * 2));
      const sh = Math.max(10, Math.min(pageCanvas.height - sy, Math.ceil(seg.box.h * pageCanvas.height) + padY * 2));

      const sub = document.createElement('canvas');
      sub.width = sw;
      sub.height = sh;
      sub.getContext('2d')!.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

      // Try dual-script non-cursive numeric recognizer first on digit/date segments
      const segNumeric = recognizeNumericCanvas(sub, preferArabicIndic, 'auto');
      if (
        segNumeric.isNonCursiveNumeric &&
        segNumeric.componentCount >= 2 &&
        (looksLikeCorruptedNumericOcr(seg.text) ||
          (!containsArabicLetters(seg.text) &&
            !/[A-Za-z]{2,}/.test(seg.text) &&
            !(isWesternDigitString(seg.text) && !segNumeric.usedArabicIndic && seg.confidence >= 0.8) &&
            seg.confidence < 0.85) ||
          (segNumeric.usedArabicIndic &&
            /[\u0660-\u0669]/.test(seg.text) &&
            segNumeric.text !== seg.text &&
            seg.confidence < 0.84))
      ) {
        seg.text = segNumeric.text;
        seg.confidence = Math.max(seg.confidence, segNumeric.confidence);
        continue;
      }

      if (!cropNorm) {
        const lineScale = sh < 34 ? Math.min(1.8, 40 / Math.max(8, sh)) : 1.0;
        const subPrep = prepareCanvasForLocalOcr(sub, lineScale, 1400, 18);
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
  }

  onProgress?.(100);

  // Preload likely fonts before calibrating heights against original pixels
  await Promise.all([
    ensureFontLoaded('noto-naskh-arabic', 400),
    ensureFontLoaded('noto-naskh-arabic', 500),
    ensureFontLoaded('noto-sans-arabic', 400),
    ensureFontLoaded('dm-sans', 400),
  ]);

  const wholePaperCtx = buildWholePaperContext(pageCanvas, existingBlocks ?? [], heightPt);

  let scanVotes = 0;
  let blurSum = 0;
  let grainSum = 0;

  const rawBlocks: TextBlock[] = rawSegments.map((seg) => {
    const box = snapBoxToInk(pageCanvas, seg.box);
    const sampled = sampleBlockPixels(pageCanvas, box);
    const isPhoto = sampled.isPhotoOrScan;
    if (isPhoto) scanVotes++;
    blurSum += sampled.estimatedBlurPx;
    grainSum += sampled.grainStdDev;

    const candidateCategory = inferFontCategory(seg.text, isPhoto);
    const matched = resolveFontWithWholePaper(seg.text, candidateCategory, isPhoto, wholePaperCtx);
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
    const fontSizePt = Math.max(5.5, calibrated.fontSizePt || fallbackPt);

    const container = detectEnclosingContainerNorm(pageCanvas, box, wholePaperCtx.profile);
    const inferredAlign = inferAlignmentFromGeometry({
      box,
      direction: dir,
      containerLeftNorm: container.leftNorm,
      containerRightNorm: container.rightNorm,
      otherBoxes: [
        ...(existingBlocks ?? []).map((b) => b.box),
        ...rawSegments.filter((r) => r !== seg).map((r) => r.box),
      ],
    });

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
      align: inferredAlign,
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

  const blocks = harmonizeBlocksWithWholePaper(rawBlocks, pageCanvas, heightPt, {
    existingBlocks,
    preserveExplicitAlign: false,
  });

  const count = Math.max(1, blocks.length);
  return {
    blocks,
    isScannedOrPhoto: scanVotes >= Math.ceil(blocks.length * 0.35),
    estimatedBlur: Number(Math.min(1, blurSum / count).toFixed(2)),
    estimatedGrain: Number(Math.min(1, grainSum / count / 12).toFixed(2)),
  };
}
