import type { TextBlock, TextStyle } from '../types/pdf';
import { containsArabicLetters, isPureArabicDigits } from './fonts';

export type ScriptBucket = 'arabic' | 'digits' | 'latin' | 'mixed';

export interface ScriptLearnedProfile {
  sampleCount: number;
  fontCounts: Record<string, number>;
  avgWeight: number;
  avgSizeRatio: number;
  avgBlurPx: number;
  avgGrainStrength: number;
  avgOpacity: number;
  avgLetterSpacingPt: number;
  avgOffsetXPt: number;
  avgOffsetYPt: number;
}

export interface AiCorrectionLesson {
  id: string;
  script: ScriptBucket;
  field: string;
  aiValue: string | number | boolean;
  userValue: string | number | boolean;
  timestamp: number;
}

export interface StyleExampleRecord {
  script: ScriptBucket;
  textSample: string;
  fontFamily: string;
  fontWeight: number;
  fontSizePt: number;
  color: string;
  letterSpacingPt: number;
  blurPx: number;
  grainStrength: number;
  opacity: number;
  offsetXPt: number;
  offsetYPt: number;
  rotationDeg: number;
  timestamp: number;
}

export interface AiMemoryState {
  version: 1;
  totalLearnedEdits: number;
  byScript: Partial<Record<ScriptBucket, ScriptLearnedProfile>>;
  aiCorrections: AiCorrectionLesson[];
  userInstructions: Array<{ text: string; script: ScriptBucket; timestamp: number }>;
  recentExamples: StyleExampleRecord[];
}

const STORAGE_KEY = 'claritypdf_ai_memory_v1';
const MAX_CORRECTIONS = 18;
const MAX_INSTRUCTIONS = 14;
const MAX_EXAMPLES = 10;

const STYLE_INSTRUCTION_KEYWORDS = [
  'خط',
  'أنحف',
  'أعرض',
  'أغمق',
  'أفتح',
  'حجم',
  'تباعد',
  'ميل',
  'نعومة',
  'ملمس',
  'أصغر',
  'أكبر',
  'لون',
  'طابق',
  'نفس',
  'حادة',
  'خفيف',
  'عريض',
  'thin',
  'thinner',
  'bold',
  'bolder',
  'darker',
  'lighter',
  'font',
  'size',
  'spacing',
  'blur',
  'sharp',
  'grain',
  'opacity',
  'tilt',
  'match',
  'nudge',
  'offset',
  'align',
  'prefer',
  'always',
  'never',
];

function createEmptyMemory(): AiMemoryState {
  return {
    version: 1,
    totalLearnedEdits: 0,
    byScript: {},
    aiCorrections: [],
    userInstructions: [],
    recentExamples: [],
  };
}

export function classifyScriptBucket(text: string): ScriptBucket {
  const trimmed = (text || '').trim();
  if (!trimmed) return 'mixed';
  if (isPureArabicDigits(trimmed)) return 'digits';
  if (/^[0-9\s/\-.:,]+$/.test(trimmed)) return 'digits';
  const hasAr = containsArabicLetters(trimmed);
  const hasLat = /[A-Za-z]/.test(trimmed);
  if (hasAr && hasLat) return 'mixed';
  if (hasAr) return 'arabic';
  if (hasLat) return 'latin';
  return 'mixed';
}

export function getScriptLabelAr(script: ScriptBucket): string {
  switch (script) {
    case 'arabic':
      return 'نصوص عربية';
    case 'digits':
      return 'أرقام وتواريخ';
    case 'latin':
      return 'نصوص إنجليزية';
    case 'mixed':
    default:
      return 'نصوص مختلطة';
  }
}

export function loadAiMemory(): AiMemoryState {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createEmptyMemory();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyMemory();
    const parsed = JSON.parse(raw) as Partial<AiMemoryState>;
    if (parsed && parsed.version === 1) {
      return {
        version: 1,
        totalLearnedEdits: Number(parsed.totalLearnedEdits) || 0,
        byScript: parsed.byScript && typeof parsed.byScript === 'object' ? parsed.byScript : {},
        aiCorrections: Array.isArray(parsed.aiCorrections) ? parsed.aiCorrections.slice(-MAX_CORRECTIONS) : [],
        userInstructions: Array.isArray(parsed.userInstructions)
          ? parsed.userInstructions.slice(-MAX_INSTRUCTIONS)
          : [],
        recentExamples: Array.isArray(parsed.recentExamples) ? parsed.recentExamples.slice(-MAX_EXAMPLES) : [],
      };
    }
  } catch {
    // Corrupted local storage entry — reset gracefully
  }
  return createEmptyMemory();
}

export function saveAiMemory(memory: AiMemoryState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memory));
  } catch {
    // Ignore quota errors
  }
}

export function clearAiMemory(): AiMemoryState {
  const empty = createEmptyMemory();
  saveAiMemory(empty);
  return empty;
}

function runningAvg(prev: number, count: number, next: number): number {
  const weight = Math.min(count, 12);
  return (prev * weight + next) / (weight + 1);
}

/**
 * Records a user-committed manual style edit into persistent learning memory,
 * and captures explicit AI -> User correction lessons whenever the user adjusts
 * a block right after the AI edited it.
 */
export function recordManualEditLearning(
  memory: AiMemoryState,
  block: TextBlock,
  previousAiSnapshot?: {
    style: TextStyle;
    offsetXPt: number;
    offsetYPt: number;
  } | null,
): AiMemoryState {
  const script = classifyScriptBucket(block.text || block.originalText);
  const now = Date.now();
  const next: AiMemoryState = {
    ...memory,
    totalLearnedEdits: memory.totalLearnedEdits + 1,
    byScript: { ...memory.byScript },
    aiCorrections: [...memory.aiCorrections],
    userInstructions: [...memory.userInstructions],
    recentExamples: [...memory.recentExamples],
  };

  // Check if user changed style meaningfully from originalStyle OR corrected AI
  const orig = block.originalStyle;
  const cur = block.style;
  const sizeRatio = orig.fontSizePt > 0 ? Math.max(0.5, Math.min(1.8, cur.fontSizePt / orig.fontSizePt)) : 1;

  const prev = next.byScript[script];
  if (!prev) {
    next.byScript[script] = {
      sampleCount: 1,
      fontCounts: { [cur.fontFamily]: 1 },
      avgWeight: cur.fontWeight,
      avgSizeRatio: Number(sizeRatio.toFixed(3)),
      avgBlurPx: Number(cur.blurPx.toFixed(3)),
      avgGrainStrength: Number(cur.grainStrength.toFixed(3)),
      avgOpacity: Number(cur.opacity.toFixed(3)),
      avgLetterSpacingPt: Number(cur.letterSpacingPt.toFixed(3)),
      avgOffsetXPt: Number(block.offsetXPt.toFixed(2)),
      avgOffsetYPt: Number(block.offsetYPt.toFixed(2)),
    };
  } else {
    const fc = { ...prev.fontCounts, [cur.fontFamily]: (prev.fontCounts[cur.fontFamily] || 0) + 1 };
    const c = prev.sampleCount;
    next.byScript[script] = {
      sampleCount: c + 1,
      fontCounts: fc,
      avgWeight: Math.round(runningAvg(prev.avgWeight, c, cur.fontWeight)),
      avgSizeRatio: Number(runningAvg(prev.avgSizeRatio, c, sizeRatio).toFixed(3)),
      avgBlurPx: Number(runningAvg(prev.avgBlurPx, c, cur.blurPx).toFixed(3)),
      avgGrainStrength: Number(runningAvg(prev.avgGrainStrength, c, cur.grainStrength).toFixed(3)),
      avgOpacity: Number(runningAvg(prev.avgOpacity, c, cur.opacity).toFixed(3)),
      avgLetterSpacingPt: Number(runningAvg(prev.avgLetterSpacingPt, c, cur.letterSpacingPt).toFixed(3)),
      avgOffsetXPt: Number(runningAvg(prev.avgOffsetXPt, c, block.offsetXPt).toFixed(2)),
      avgOffsetYPt: Number(runningAvg(prev.avgOffsetYPt, c, block.offsetYPt).toFixed(2)),
    };
  }

  // If this block was recently edited by AI and the user adjusted any style field, record a correction lesson!
  if (previousAiSnapshot) {
    const aiS = previousAiSnapshot.style;
    const pushCorrection = (field: string, aiVal: string | number | boolean, userVal: string | number | boolean) => {
      // Replace duplicate recent correction for same script+field to stay sharp and relevant
      next.aiCorrections = next.aiCorrections.filter((l) => !(l.script === script && l.field === field));
      next.aiCorrections.push({
        id: `cor_${now}_${Math.random().toString(36).slice(2, 6)}`,
        script,
        field,
        aiValue: aiVal,
        userValue: userVal,
        timestamp: now,
      });
    };

    if (aiS.fontFamily !== cur.fontFamily) pushCorrection('fontFamily', aiS.fontFamily, cur.fontFamily);
    if (aiS.fontWeight !== cur.fontWeight) pushCorrection('fontWeight', aiS.fontWeight, cur.fontWeight);
    if (Math.abs(aiS.fontSizePt - cur.fontSizePt) >= 0.4) {
      pushCorrection('fontSizePt', Number(aiS.fontSizePt.toFixed(1)), Number(cur.fontSizePt.toFixed(1)));
    }
    if (aiS.color.toLowerCase() !== cur.color.toLowerCase()) {
      pushCorrection('color', aiS.color.toLowerCase(), cur.color.toLowerCase());
    }
    if (Math.abs(aiS.letterSpacingPt - cur.letterSpacingPt) >= 0.15) {
      pushCorrection(
        'letterSpacingPt',
        Number(aiS.letterSpacingPt.toFixed(2)),
        Number(cur.letterSpacingPt.toFixed(2)),
      );
    }
    if (Math.abs(aiS.blurPx - cur.blurPx) >= 0.08) {
      pushCorrection('blurPx', Number(aiS.blurPx.toFixed(2)), Number(cur.blurPx.toFixed(2)));
    }
    if (Math.abs(aiS.grainStrength - cur.grainStrength) >= 0.1) {
      pushCorrection(
        'grainStrength',
        Number(aiS.grainStrength.toFixed(2)),
        Number(cur.grainStrength.toFixed(2)),
      );
    }
    if (Math.abs(aiS.opacity - cur.opacity) >= 0.04) {
      pushCorrection('opacity', Number(aiS.opacity.toFixed(2)), Number(cur.opacity.toFixed(2)));
    }
    if (Math.abs(aiS.rotationDeg - cur.rotationDeg) >= 0.4) {
      pushCorrection(
        'rotationDeg',
        Number(aiS.rotationDeg.toFixed(1)),
        Number(cur.rotationDeg.toFixed(1)),
      );
    }
    if (Math.abs(previousAiSnapshot.offsetXPt - block.offsetXPt) >= 0.4) {
      pushCorrection('offsetXPt', previousAiSnapshot.offsetXPt, block.offsetXPt);
    }
    if (Math.abs(previousAiSnapshot.offsetYPt - block.offsetYPt) >= 0.4) {
      pushCorrection('offsetYPt', previousAiSnapshot.offsetYPt, block.offsetYPt);
    }
    next.aiCorrections = next.aiCorrections.slice(-MAX_CORRECTIONS);
  }

  // Update recent examples (dedup same text snippet so diverse samples are preserved)
  const textSample = (block.text || block.originalText).trim().slice(0, 32);
  if (textSample) {
    const record: StyleExampleRecord = {
      script,
      textSample,
      fontFamily: cur.fontFamily,
      fontWeight: cur.fontWeight,
      fontSizePt: Number(cur.fontSizePt.toFixed(1)),
      color: cur.color.toLowerCase(),
      letterSpacingPt: Number(cur.letterSpacingPt.toFixed(2)),
      blurPx: Number(cur.blurPx.toFixed(2)),
      grainStrength: Number(cur.grainStrength.toFixed(2)),
      opacity: Number(cur.opacity.toFixed(2)),
      offsetXPt: Number(block.offsetXPt.toFixed(1)),
      offsetYPt: Number(block.offsetYPt.toFixed(1)),
      rotationDeg: Number(cur.rotationDeg.toFixed(1)),
      timestamp: now,
    };
    next.recentExamples = [
      ...next.recentExamples.filter((ex) => !(ex.script === script && ex.textSample === textSample)),
      record,
    ].slice(-MAX_EXAMPLES);
  }

  saveAiMemory(next);
  return next;
}

/**
 * Saves concise style instructions from user's chat/voice prompt when they express formatting preferences.
 */
export function recordUserInstruction(
  memory: AiMemoryState,
  instructionText: string,
  contextText?: string,
): AiMemoryState {
  const cleaned = (instructionText || '').trim().replace(/\s+/g, ' ');
  if (cleaned.length < 6 || cleaned.length > 220) return memory;
  // Skip generic auto-match button prompt
  if (cleaned.includes('قارن صورتي قبل (الأصل) وبعد (التعديل الحالي)')) return memory;

  const lower = cleaned.toLowerCase();
  const isStylePref = STYLE_INSTRUCTION_KEYWORDS.some((kw) => lower.includes(kw));
  if (!isStylePref) return memory;

  const script = classifyScriptBucket(contextText || cleaned);
  const exists = memory.userInstructions.some(
    (item) => item.text.toLowerCase() === lower,
  );
  if (exists) return memory;

  const next: AiMemoryState = {
    ...memory,
    userInstructions: [
      ...memory.userInstructions,
      { text: cleaned.slice(0, 140), script, timestamp: Date.now() },
    ].slice(-MAX_INSTRUCTIONS),
  };
  saveAiMemory(next);
  return next;
}

export function getTopFontForProfile(profile: ScriptLearnedProfile): string | null {
  const entries = Object.entries(profile.fontCounts || {});
  if (entries.length === 0) return null;
  entries.sort((a, b) => b[1] - a[1]);
  return entries[0][0];
}

/**
 * Builds a compact, high-signal learned profile payload sent to /api/agent-edit
 * so the AI starts every request with the user's accumulated experience.
 */
export function buildMemoryPromptPayload(memory: AiMemoryState, targetText?: string) {
  if (memory.totalLearnedEdits === 0 && memory.userInstructions.length === 0 && memory.aiCorrections.length === 0) {
    return null;
  }
  const activeScript = targetText ? classifyScriptBucket(targetText) : null;
  const scriptSummaries: Record<string, any> = {};

  for (const [k, p] of Object.entries(memory.byScript)) {
    if (!p || p.sampleCount === 0) continue;
    scriptSummaries[k] = {
      samples: p.sampleCount,
      preferredFont: getTopFontForProfile(p),
      avgWeight: p.avgWeight,
      avgSizeRatio: p.avgSizeRatio,
      avgBlurPx: p.avgBlurPx,
      avgGrainStrength: p.avgGrainStrength,
      avgOpacity: p.avgOpacity,
      avgLetterSpacingPt: p.avgLetterSpacingPt,
      avgOffsetXPt: p.avgOffsetXPt,
      avgOffsetYPt: p.avgOffsetYPt,
    };
  }

  return {
    totalLearnedEdits: memory.totalLearnedEdits,
    activeScript,
    scriptPreferences: scriptSummaries,
    recentAiCorrections: memory.aiCorrections.slice(-10).map((c) => ({
      script: c.script,
      field: c.field,
      aiUsed: c.aiValue,
      userCorrectedTo: c.userValue,
    })),
    userStylePreferences: memory.userInstructions.slice(-8).map((i) => i.text),
    recentExamples: memory.recentExamples.slice(-5).map((e) => ({
      script: e.script,
      sample: e.textSample,
      fontFamily: e.fontFamily,
      fontWeight: e.fontWeight,
      fontSizePt: e.fontSizePt,
      color: e.color,
      letterSpacingPt: e.letterSpacingPt,
      blurPx: e.blurPx,
      grainStrength: e.grainStrength,
      opacity: e.opacity,
      rotationDeg: e.rotationDeg,
    })),
  };
}
