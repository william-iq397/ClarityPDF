import type { BoundingBoxNorm, FontCategory, TextAlign, TextBlock, TextDirection } from '../types/pdf';
import { containsArabic, containsArabicLetters, detectDirection, matchFontByCategory } from './fonts';

interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface PageInkProfile {
  contentLeftNorm: number;
  contentRightNorm: number;
  medianBodyHeightNorm: number;
  medianBodyPt: number;
  lineHeightsNorm: number[];
  likelyArabicCategory: 'arabic_naskh' | 'arabic_sans';
  likelyLatinCategory: 'serif' | 'sans';
  sampleWidth: number;
  sampleHeight: number;
}

export interface WholePaperContext {
  profile: PageInkProfile;
  existingBlocks: TextBlock[];
  dominantArabicFontFamily: string | null;
  dominantLatinFontFamily: string | null;
  medianExistingBodyPt: number | null;
  pageHeightPt: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Pure helper: Computes the dominant fontFamily among peer blocks matching a script bucket.
 */
export function getDominantFontFamilyForScript(
  blocks: TextBlock[],
  isArabic: boolean,
): string | null {
  const counts = new Map<string, number>();
  for (const b of blocks) {
    const txt = (b.text || b.originalText || '').trim();
    if (!txt) continue;
    const blockIsAr = containsArabic(txt);
    if (blockIsAr !== isArabic) continue;
    const weight = Math.max(1, Math.min(6, Math.round(txt.length / 6)));
    counts.set(b.style.fontFamily, (counts.get(b.style.fontFamily) || 0) + weight);
  }
  let bestId: string | null = null;
  let bestScore = 0;
  for (const [id, score] of counts.entries()) {
    if (score > bestScore) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId;
}

/**
 * Pure helper: Infers alignment ('left' | 'center' | 'right') from the whole paper's perspective
 * using enclosing container bounds (table cell or page margins), page center, and peer column blocks.
 */
export function inferAlignmentFromGeometry({
  box,
  direction,
  containerLeftNorm,
  containerRightNorm,
  otherBoxes = [],
}: {
  box: BoundingBoxNorm;
  direction: TextDirection;
  containerLeftNorm: number;
  containerRightNorm: number;
  otherBoxes?: BoundingBoxNorm[];
}): TextAlign {
  const boxCenter = box.x + box.w / 2;
  const boxRight = box.x + box.w;
  const contW = Math.max(0.04, containerRightNorm - containerLeftNorm);
  const contCenter = (containerLeftNorm + containerRightNorm) / 2;

  const leftGap = box.x - containerLeftNorm;
  const rightGap = containerRightNorm - boxRight;

  // 1. Check horizontal centering inside its enclosing container (cell or page content bounds)
  // AND/OR true full-page horizontal centering (0.5) for standalone titles/headers.
  const isNarrowEnoughForAlign = box.w <= contW * 0.82;
  if (isNarrowEnoughForAlign && leftGap > 0.012 && rightGap > 0.012) {
    const gapBalance = Math.min(leftGap, rightGap) / Math.max(leftGap, rightGap);
    const centerDist = Math.abs(boxCenter - contCenter);
    if (centerDist <= Math.max(0.024, contW * 0.065) && gapBalance >= 0.52) {
      return 'center';
    }
  }

  // Standalone full-page centered heading (e.g. "وصل قبض")
  if (box.w <= 0.62 && Math.abs(boxCenter - 0.5) <= 0.024 && box.x > 0.08 && boxRight < 0.92) {
    // Make sure it isn't actually hugging a cell wall on one side
    if (leftGap > 0.02 && rightGap > 0.02) {
      return 'center';
    }
  }

  // 2. Check peer blocks vertically above/below that share a clear column edge or center axis
  let leftVotes = 0;
  let rightVotes = 0;
  let centerVotes = 0;
  const colTol = 0.016;

  for (const ob of otherBoxes) {
    // Only compare blocks that overlap horizontally or sit in roughly the same vertical region
    const horizOverlap = Math.min(boxRight, ob.x + ob.w) - Math.max(box.x, ob.x);
    if (horizOverlap <= -0.05) continue;
    // Skip same row blocks (different columns!)
    if (Math.abs(ob.y - box.y) < Math.max(box.h, ob.h) * 0.8) continue;

    const obRight = ob.x + ob.w;
    const obCenter = ob.x + ob.w / 2;

    if (Math.abs(ob.x - box.x) <= colTol) leftVotes++;
    if (Math.abs(obRight - boxRight) <= colTol) rightVotes++;
    if (Math.abs(obCenter - boxCenter) <= colTol) centerVotes++;
  }

  if (centerVotes >= 1 && centerVotes > leftVotes && centerVotes > rightVotes && leftGap > 0.01 && rightGap > 0.01) {
    return 'center';
  }
  if (rightVotes > leftVotes && rightVotes >= 1) {
    return 'right';
  }
  if (leftVotes > rightVotes && leftVotes >= 1) {
    return 'left';
  }

  // 3. Margin hugging inside the container
  if (leftGap < 0.035 && rightGap > leftGap * 2.2) return 'left';
  if (rightGap < 0.035 && leftGap > rightGap * 2.2) return 'right';

  return direction === 'rtl' ? 'right' : 'left';
}

/**
 * Scans a lightweight downsampled copy of the entire page canvas to profile:
 * - true document ink margins
 * - horizontal text band heights (body text scale across the whole paper)
 * - dominant stroke/font style (Naskh/Serif vs Sans)
 */
export function detectPageInkProfile(
  pageCanvas: HTMLCanvasElement,
  pageHeightPt: number,
): PageInkProfile {
  const targetW = Math.min(520, Math.max(120, pageCanvas.width));
  const ratio = targetW / Math.max(1, pageCanvas.width);
  const sw = Math.max(60, Math.round(pageCanvas.width * ratio));
  const sh = Math.max(60, Math.round(pageCanvas.height * ratio));

  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      contentLeftNorm: 0.06,
      contentRightNorm: 0.94,
      medianBodyHeightNorm: 0.022,
      medianBodyPt: 13.5,
      lineHeightsNorm: [],
      likelyArabicCategory: 'arabic_naskh',
      likelyLatinCategory: 'sans',
      sampleWidth: sw,
      sampleHeight: sh,
    };
  }

  ctx.drawImage(pageCanvas, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;

  // Estimate bright paper luminance per page
  const lums: number[] = [];
  for (let y = 4; y < sh - 4; y += 6) {
    for (let x = 4; x < sw - 4; x += 6) {
      const i = (y * sw + x) * 4;
      lums.push(luminance(data[i], data[i + 1], data[i + 2]));
    }
  }
  lums.sort((a, b) => a - b);
  const paperLum = lums.length > 0 ? lums[Math.floor(lums.length * 0.78)] : 245;
  const darkThresh = Math.max(40, paperLum - 32);

  // Horizontal ink projection per row (ignoring full-width horizontal table borders)
  const rowDarkCounts = new Int32Array(sh);
  const colDarkCounts = new Int32Array(sw);
  let horizEdgeHits = 0;
  let vertEdgeHits = 0;

  for (let y = 2; y < sh - 2; y++) {
    let rowHits = 0;
    for (let x = 2; x < sw - 2; x++) {
      const i = (y * sw + x) * 4;
      const lum = luminance(data[i], data[i + 1], data[i + 2]);
      if (lum < darkThresh) {
        rowHits++;
        colDarkCounts[x]++;
      }
      // Measure stroke modulation (horizontal vs vertical transitions) for Naskh/Serif vs Sans hint
      if (x % 2 === 0 && y % 2 === 0) {
        const rightLum = luminance(data[i + 4], data[i + 5], data[i + 6]);
        const downI = ((y + 1) * sw + x) * 4;
        const downLum = luminance(data[downI], data[downI + 1], data[downI + 2]);
        if (Math.abs(lum - rightLum) > 28) horizEdgeHits++;
        if (Math.abs(lum - downLum) > 28) vertEdgeHits++;
      }
    }
    // Ignore horizontal table border lines (> 55% of width solid dark)
    rowDarkCounts[y] = rowHits > sw * 0.52 ? 0 : rowHits;
  }

  // Content margins from columns that contain genuine non-border ink
  const marginY0 = Math.floor(sh * 0.04);
  const marginY1 = Math.floor(sh * 0.96);
  let minCol = Math.floor(sw * 0.04);
  let maxCol = Math.ceil(sw * 0.96);
  for (let x = Math.floor(sw * 0.03); x < Math.floor(sw * 0.45); x++) {
    if (colDarkCounts[x] >= 3 && colDarkCounts[x] < (marginY1 - marginY0) * 0.45) {
      minCol = x;
      break;
    }
  }
  for (let x = Math.floor(sw * 0.97); x > Math.floor(sw * 0.55); x--) {
    if (colDarkCounts[x] >= 3 && colDarkCounts[x] < (marginY1 - marginY0) * 0.45) {
      maxCol = x;
      break;
    }
  }

  // Extract distinct horizontal text line bands
  const minRowInk = Math.max(4, Math.round(sw * 0.015));
  const lineHeightsNorm: number[] = [];
  let inBand = false;
  let bandStart = 0;

  for (let y = 0; y < sh; y++) {
    const active = rowDarkCounts[y] >= minRowInk;
    if (active && !inBand) {
      inBand = true;
      bandStart = y;
    } else if (!active && inBand) {
      inBand = false;
      const bandH = y - bandStart;
      // Valid text line height at ~520px page width is roughly 4..44px
      if (bandH >= 4 && bandH <= sh * 0.09) {
        lineHeightsNorm.push(bandH / sh);
      }
    }
  }

  const medianHNorm = median(lineHeightsNorm, 0.021);
  // Rough PT conversion (~0.78 cap/ascender-to-em ratio for mixed lines)
  const medianBodyPt = Number(clamp(medianHNorm * pageHeightPt * 0.86, 7.5, 36).toFixed(1));

  // Classic printed Arabic (Naskh/Traditional) & serif Latin tend to show stronger horizontal-vs-vertical modulation
  // and slightly warmer/scanned paper backgrounds
  const isTinted = paperLum < 226;
  const edgeRatio = vertEdgeHits / Math.max(1, horizEdgeHits);
  const likelyArabicCategory: 'arabic_naskh' | 'arabic_sans' =
    isTinted || edgeRatio > 1.04 ? 'arabic_naskh' : 'arabic_sans';
  const likelyLatinCategory: 'serif' | 'sans' =
    edgeRatio > 1.18 ? 'serif' : 'sans';

  return {
    contentLeftNorm: clamp(minCol / sw, 0.02, 0.35),
    contentRightNorm: clamp(maxCol / sw, 0.65, 0.98),
    medianBodyHeightNorm: medianHNorm,
    medianBodyPt,
    lineHeightsNorm,
    likelyArabicCategory,
    likelyLatinCategory,
    sampleWidth: sw,
    sampleHeight: sh,
  };
}

/**
 * Finds the enclosing table cell borders (or page margins) around `box` on `pageCanvas`.
 */
export function detectEnclosingContainerNorm(
  pageCanvas: HTMLCanvasElement,
  box: BoundingBoxNorm,
  profile: PageInkProfile,
): { leftNorm: number; rightNorm: number } {
  const ctx = pageCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { leftNorm: profile.contentLeftNorm, rightNorm: profile.contentRightNorm };
  }

  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const bx = clamp(Math.floor(box.x * cw), 0, cw - 2);
  const by = clamp(Math.floor(box.y * ch), 0, ch - 2);
  const bw = clamp(Math.ceil(box.w * cw), 4, cw - bx);
  const bh = clamp(Math.ceil(box.h * ch), 4, ch - by);

  // Sample a tall vertical strip spanning 2.2x box height centered on the box across full width
  const sy = clamp(Math.floor(by - bh * 0.6), 0, ch - 4);
  const ey = clamp(Math.ceil(by + bh * 1.6), sy + 4, ch);
  const sh = ey - sy;

  const strip = ctx.getImageData(0, sy, cw, sh).data;

  // Estimate local clean background luminance above/below center
  let bgSamples: number[] = [];
  for (let x = bx; x < bx + bw; x += Math.max(1, Math.floor(bw / 16))) {
    const topI = x * 4;
    const botI = ((sh - 1) * cw + x) * 4;
    bgSamples.push(luminance(strip[topI], strip[topI + 1], strip[topI + 2]));
    bgSamples.push(luminance(strip[botI], strip[botI + 1], strip[botI + 2]));
  }
  bgSamples.sort((a, b) => a - b);
  const bgLum = bgSamples.length > 0 ? bgSamples[Math.floor(bgSamples.length * 0.72)] : 245;
  const borderThresh = Math.max(30, bgLum - 42);

  // A vertical table border line has >75% dark pixels spanning the tall 2.2x box height window
  const isVerticalBorderCol = (x: number): boolean => {
    let darkCount = 0;
    const stepY = Math.max(1, Math.floor(sh / 24));
    let total = 0;
    for (let y = 0; y < sh; y += stepY) {
      total++;
      const i = (y * cw + x) * 4;
      if (luminance(strip[i], strip[i + 1], strip[i + 2]) < borderThresh) {
        darkCount++;
      }
    }
    return total >= 6 && darkCount / total >= 0.72;
  };

  let leftNorm = profile.contentLeftNorm;
  for (let x = bx - 3; x >= Math.floor(profile.contentLeftNorm * cw); x--) {
    if (isVerticalBorderCol(x)) {
      leftNorm = (x + 2) / cw;
      break;
    }
  }

  let rightNorm = profile.contentRightNorm;
  for (let x = bx + bw + 3; x <= Math.ceil(profile.contentRightNorm * cw); x++) {
    if (isVerticalBorderCol(x)) {
      rightNorm = (x - 2) / cw;
      break;
    }
  }

  // Sanity guard so container is always meaningfully wider than the box itself
  if (rightNorm - leftNorm < box.w + 0.01) {
    return { leftNorm: profile.contentLeftNorm, rightNorm: profile.contentRightNorm };
  }
  return { leftNorm, rightNorm };
}

/**
 * Measures how much blank paper space exists immediately to the LEFT and RIGHT
 * of `blockBox` on the whole page before colliding with a table line, neighbor text ink,
 * another TextBlock on the same row, or page margin.
 * Used by `renderEditedBlockPatch` so edited text expands cleanly instead of shrinking!
 */
export function measureAvailablePaperSpanPx(
  pageCanvas: HTMLCanvasElement,
  blockBox: BoundingBoxNorm,
  otherBlocks?: TextBlock[],
  selfBlockId?: string,
): { freeLeftPx: number; freeRightPx: number } {
  const cw = pageCanvas.width;
  const ch = pageCanvas.height;
  const bx = clamp(Math.floor(blockBox.x * cw), 0, cw - 2);
  const by = clamp(Math.floor(blockBox.y * ch), 0, ch - 2);
  const bw = clamp(Math.ceil(blockBox.w * cw), 4, cw - bx);
  const bh = clamp(Math.ceil(blockBox.h * ch), 4, ch - by);

  const marginPx = Math.max(8, Math.round(cw * 0.02));
  const safePadPx = Math.max(6, Math.round(bh * 0.28));

  let limitLeftX = marginPx;
  let limitRightX = cw - marginPx;

  // 1. Check other blocks on the same horizontal row
  if (otherBlocks && otherBlocks.length > 0) {
    const myTop = blockBox.y;
    const myBot = blockBox.y + blockBox.h;
    const myLeft = blockBox.x;
    const myRight = blockBox.x + blockBox.w;
    for (const ob of otherBlocks) {
      if (selfBlockId && ob.id === selfBlockId) continue;
      const obTop = ob.box.y;
      const obBot = ob.box.y + ob.box.h;
      const yOverlap = Math.min(myBot, obBot) - Math.max(myTop, obTop);
      if (yOverlap <= Math.min(blockBox.h, ob.box.h) * 0.22) continue;

      const obRightPx = Math.ceil((ob.box.x + ob.box.w) * cw) + safePadPx;
      const obLeftPx = Math.floor(ob.box.x * cw) - safePadPx;
      if (ob.box.x + ob.box.w <= myLeft + 0.005) {
        limitLeftX = Math.max(limitLeftX, obRightPx);
      } else if (ob.box.x >= myRight - 0.005) {
        limitRightX = Math.min(limitRightX, obLeftPx);
      }
    }
  }

  // 2. Scan real pixels inside the middle 64% vertical band of the line
  // (avoids top/bottom horizontal table borders while catching vertical borders & neighbor text)
  const ctx = pageCanvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    const bandTop = clamp(Math.floor(by + bh * 0.16), 0, ch - 2);
    const bandBot = clamp(Math.ceil(by + bh * 0.84), bandTop + 2, ch);
    const bandH = bandBot - bandTop;
    const rowData = ctx.getImageData(0, bandTop, cw, bandH).data;

    // Sample local clean background around top/bottom edges of box
    const bgVals: number[] = [];
    for (let x = bx; x < bx + bw; x += Math.max(1, Math.floor(bw / 16))) {
      const i0 = x * 4;
      bgVals.push(luminance(rowData[i0], rowData[i0 + 1], rowData[i0 + 2]));
    }
    bgVals.sort((a, b) => a - b);
    const bgLum = bgVals.length > 0 ? bgVals[Math.floor(bgVals.length * 0.78)] : 245;
    const inkThresh = Math.max(30, bgLum - 36);

    const colHasObstacle = (x: number): boolean => {
      let hits = 0;
      for (let y = 0; y < bandH; y++) {
        const i = (y * cw + x) * 4;
        if (luminance(rowData[i], rowData[i + 1], rowData[i + 2]) < inkThresh) {
          hits++;
          if (hits >= 2) return true;
        }
      }
      return false;
    };

    // Walk LEFT starting slightly past any immediate edge punctuation/margin
    const startLeft = Math.max(limitLeftX, bx - 4);
    for (let x = startLeft; x >= limitLeftX; x--) {
      if (colHasObstacle(x)) {
        limitLeftX = Math.max(limitLeftX, x + safePadPx);
        break;
      }
    }

    // Walk RIGHT
    const startRight = Math.min(limitRightX, bx + bw + 4);
    for (let x = startRight; x <= limitRightX; x++) {
      if (colHasObstacle(x)) {
        limitRightX = Math.min(limitRightX, x - safePadPx);
        break;
      }
    }
  }

  return {
    freeLeftPx: Math.max(0, bx - limitLeftX),
    freeRightPx: Math.max(0, limitRightX - (bx + bw)),
  };
}

/**
 * Builds the WholePaperContext once per scan/calibration pass.
 */
export function buildWholePaperContext(
  pageCanvas: HTMLCanvasElement,
  existingBlocks: TextBlock[],
  pageHeightPt: number,
): WholePaperContext {
  const profile = detectPageInkProfile(pageCanvas, pageHeightPt);
  const dominantArabicFontFamily = getDominantFontFamilyForScript(existingBlocks, true);
  const dominantLatinFontFamily = getDominantFontFamilyForScript(existingBlocks, false);

  const existingSizes = existingBlocks
    .map((b) => b.style.fontSizePt)
    .filter((s) => Number.isFinite(s) && s >= 6 && s <= 36);
  const medianExistingBodyPt = existingSizes.length >= 2 ? median(existingSizes, profile.medianBodyPt) : null;

  return {
    profile,
    existingBlocks,
    dominantArabicFontFamily,
    dominantLatinFontFamily,
    medianExistingBodyPt,
    pageHeightPt,
  };
}

/**
 * Chooses the best fontCategory/fontFamily for a block from the whole paper's perspective.
 */
export function resolveFontWithWholePaper(
  text: string,
  candidateCategory: FontCategory,
  isPhoto: boolean,
  ctx: WholePaperContext,
): { fontFamily: string; fontCategory: FontCategory } {
  const isAr = containsArabic(text);
  const hasArLetters = containsArabicLetters(text);

  if (isAr) {
    if (ctx.dominantArabicFontFamily && candidateCategory !== 'arabic_display') {
      const fam = ctx.dominantArabicFontFamily;
      const cat: FontCategory =
        fam === 'noto-naskh-arabic' || fam === 'amiri' ? 'arabic_naskh' : 'arabic_sans';
      return { fontFamily: fam, fontCategory: cat };
    }
    if (hasArLetters && candidateCategory !== 'arabic_display') {
      const pickedCat =
        candidateCategory === 'arabic_naskh' || candidateCategory === 'arabic_sans'
          ? candidateCategory
          : isPhoto
            ? 'arabic_naskh'
            : ctx.profile.likelyArabicCategory;
      return matchFontByCategory(pickedCat, text);
    }
    return matchFontByCategory(candidateCategory, text);
  }

  if (ctx.dominantLatinFontFamily && candidateCategory !== 'mono') {
    const fam = ctx.dominantLatinFontFamily;
    const cat: FontCategory =
      fam === 'times-serif' || fam === 'source-serif' || fam === 'lora' ? 'serif' : 'sans';
    return { fontFamily: fam, fontCategory: cat };
  }
  return matchFontByCategory(candidateCategory, text);
}

/**
 * Harmonizes a set of extracted blocks (from AI scan, Local OCR, Region scan, or Native PDF)
 * with the whole paper's perspective:
 * 1. Corrects alignment ('left' | 'center' | 'right') against enclosing cells, margins, and peer columns.
 * 2. Harmonizes body font families across matching script tiers on the paper.
 * 3. Protects short/isolated snippets (like "١٢/١" or "من :") from undershooting the paper's peer body size!
 */
export function harmonizeBlocksWithWholePaper(
  blocks: TextBlock[],
  pageCanvas: HTMLCanvasElement,
  pageHeightPt: number,
  options?: {
    existingBlocks?: TextBlock[];
    preserveExplicitAlign?: boolean;
  },
): TextBlock[] {
  if (blocks.length === 0) return blocks;

  const existing = options?.existingBlocks ?? [];
  const allReferenceBlocks = [...existing, ...blocks];
  const ctx = buildWholePaperContext(pageCanvas, allReferenceBlocks, pageHeightPt);
  const allBoxes = allReferenceBlocks.map((b) => b.box);

  // Compute body-tier median fontSizePt across comparable single-line blocks
  const singleLineSizes = allReferenceBlocks
    .filter((b) => !b.text.includes('\n') && b.style.fontSizePt >= 7 && b.style.fontSizePt <= 30)
    .map((b) => b.style.fontSizePt);
  const peerMedianPt =
    singleLineSizes.length >= 2
      ? median(singleLineSizes, ctx.profile.medianBodyPt)
      : ctx.medianExistingBodyPt ?? ctx.profile.medianBodyPt;

  // Dominant font per script across all blocks on the page
  const domArabic = getDominantFontFamilyForScript(allReferenceBlocks, true);
  const domLatin = getDominantFontFamilyForScript(allReferenceBlocks, false);

  return blocks.map((b) => {
    const dir = b.style.direction || detectDirection(b.text);
    const otherBoxes = allBoxes.filter((ob) => ob !== b.box);

    // 1. Whole-paper alignment (check cell/margin center & peer column edges)
    const container = detectEnclosingContainerNorm(pageCanvas, b.box, ctx.profile);
    const geomAlign = inferAlignmentFromGeometry({
      box: b.box,
      direction: dir,
      containerLeftNorm: container.leftNorm,
      containerRightNorm: container.rightNorm,
      otherBoxes,
    });

    // If preserveExplicitAlign is true (e.g. AI full-page scan), trust geometric 'center'
    // when AI missed an obvious cell/page center, otherwise keep AI's judgment unless clearly wrong.
    const nextAlign: TextAlign = options?.preserveExplicitAlign
      ? geomAlign === 'center'
        ? 'center'
        : b.style.align
      : geomAlign;

    // 2. Consistent page font family for same-tier blocks
    const isAr = containsArabic(b.text);
    let nextFontFamily = b.style.fontFamily;
    let nextFontCategory = b.style.fontCategory;
    if (isAr && domArabic && b.style.fontCategory !== 'arabic_display' && b.source !== 'native') {
      nextFontFamily = domArabic;
      nextFontCategory =
        domArabic === 'noto-naskh-arabic' || domArabic === 'amiri' ? 'arabic_naskh' : 'arabic_sans';
    } else if (!isAr && domLatin && b.style.fontCategory !== 'mono' && b.source !== 'native') {
      nextFontFamily = domLatin;
      nextFontCategory =
        domLatin === 'times-serif' || domLatin === 'source-serif' || domLatin === 'lora' ? 'serif' : 'sans';
    }

    // 3. Protect short/ascender-poor snippets from dropping visibly below peer body size
    let nextSizePt = b.style.fontSizePt;
    const trimmedLen = b.text.replace(/\s+/g, '').length;
    if (
      peerMedianPt &&
      !b.text.includes('\n') &&
      nextSizePt < peerMedianPt &&
      nextSizePt >= peerMedianPt * 0.72 &&
      (trimmedLen <= 10 || b.source !== 'native')
    ) {
      // Gently blend toward peer body size if within the same typographic tier
      const gap = peerMedianPt - nextSizePt;
      if (gap <= 2.8) {
        nextSizePt = Number((nextSizePt * 0.35 + peerMedianPt * 0.65).toFixed(1));
      }
    }

    const nextStyle = {
      ...b.style,
      align: nextAlign,
      fontFamily: nextFontFamily,
      fontCategory: nextFontCategory,
      fontSizePt: nextSizePt,
    };

    return {
      ...b,
      style: nextStyle,
      originalStyle: { ...nextStyle },
    };
  });
}

/**
 * Creates a lightweight full-page overview JPEG showing the entire paper with a subtle
 * dashed box highlighting the active selection/region so AI judges font family, size, and alignment globally.
 */
export function createWholePaperOverviewImage(
  pageCanvas: HTMLCanvasElement,
  highlightBox?: BoundingBoxNorm | null,
  maxSide = 600,
  quality = 0.56,
): string {
  const w = pageCanvas.width;
  const h = pageCanvas.height;
  const ratio = Math.min(1, maxSide / Math.max(1, w, h));
  const outW = Math.max(32, Math.round(w * ratio));
  const outH = Math.max(32, Math.round(h * ratio));

  const c = document.createElement('canvas');
  c.width = outW;
  c.height = outH;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(pageCanvas, 0, 0, outW, outH);

  if (highlightBox) {
    const rx = Math.max(1, Math.round(highlightBox.x * outW));
    const ry = Math.max(1, Math.round(highlightBox.y * outH));
    const rw = Math.max(6, Math.round(highlightBox.w * outW));
    const rh = Math.max(6, Math.round(highlightBox.h * outH));

    ctx.save();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 3]);
    ctx.strokeRect(rx, ry, rw, rh);
    ctx.restore();
  }

  return c.toDataURL('image/jpeg', quality);
}

/**
 * Builds a compact JSON summary of whole-paper typography metrics for AI prompts.
 */
export function buildWholePaperAiSummary(
  blocks: TextBlock[],
  pageCanvas?: HTMLCanvasElement | null,
  pageHeightPt?: number,
) {
  const sizes = blocks
    .map((b) => b.style.fontSizePt)
    .filter((s) => Number.isFinite(s) && s >= 6 && s <= 40);

  const fontCounts: Record<string, number> = {};
  for (const b of blocks) {
    fontCounts[b.style.fontFamily] = (fontCounts[b.style.fontFamily] || 0) + 1;
  }

  const profile =
    pageCanvas && pageHeightPt ? detectPageInkProfile(pageCanvas, pageHeightPt) : null;

  return {
    dominantFonts: fontCounts,
    medianBodyFontSizePt:
      sizes.length > 0
        ? median(sizes, profile?.medianBodyPt ?? 13)
        : profile?.medianBodyPt ?? null,
    estimatedPaperMarginLeftNorm: profile ? Number(profile.contentLeftNorm.toFixed(2)) : 0.06,
    estimatedPaperMarginRightNorm: profile ? Number(profile.contentRightNorm.toFixed(2)) : 0.94,
    recommendedArabicFamily: profile?.likelyArabicCategory ?? null,
  };
}
