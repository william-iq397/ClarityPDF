import type { TextBlock } from '../types/pdf';
import { containsArabic, detectDirection } from './fonts';
import { autoCalibrateStyleToOriginal, sampleBlockPixels } from './imageForensics';
import type { AiMemoryState } from './aiMemory';
import {
  buildWholePaperContext,
  harmonizeBlocksWithWholePaper,
  resolveFontWithWholePaper,
} from './wholePaperContext';

export interface LocalCommandResult {
  reply: string;
  applied: boolean;
  targetBlockId?: string;
  revert?: boolean;
  changes?: Record<string, any>;
  edits?: Array<{ targetBlockId: string; changes: Record<string, any> }>;
}

const ARABIC_COLOR_MAP: Array<[RegExp, string]> = [
  [/أسود|اسود|black/i, '#111111'],
  [/أزرق|ازرق|كحلي|blue/i, '#1d4ed8'],
  [/أحمر|احمر|red/i, '#b91c1c'],
  [/أخضر|اخضر|green/i, '#15803d'],
  [/رمادي|رصاصي|gray|grey/i, '#4b5563'],
];

const WESTERN_TO_INDIC: Record<string, string> = {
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

function toArabicIndicDigits(str: string): string {
  return str.replace(/[0-9]/g, (d) => WESTERN_TO_INDIC[d] ?? d);
}

function toWesternDigits(str: string): string {
  return str.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function usesArabicIndicDigits(str: string): boolean {
  return /[٠-٩]/.test(str);
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isEnglishPrompt(msg: string): boolean {
  return !/[\u0600-\u06FF]/.test(msg) && /[a-zA-Z]/.test(msg);
}

function buildSelectContentPrompt(msg: string, isPartialSelection: boolean): string {
  if (isEnglishPrompt(msg)) {
    return isPartialSelection
      ? 'This content was not found in the All tab. Please select the content first and write your message again.'
      : 'Could not find that text on the page. Please select the content first and write your message again.';
  }
  return isPartialSelection
    ? 'هذا المحتوى غير موجود ضمن العناصر المحددة في تبويب «الكل». يرجى تحديد المحتوى المطلوب أولاً ثم إعادة كتابة الرسالة.'
    : 'لم يتم العثور على هذا المحتوى في الصفحة. يرجى تحديد المحتوى المطلوب أولاً ثم إعادة كتابة الرسالة.';
}

function isGenericTargetHint(hint: string): boolean {
  const h = hint.replace(/[«»"'`]/g, '').trim().toLowerCase();
  if (!h) return true;
  return /^(?:ه|ها|هذا|هذه|ذلك|تلك|النص|النص المحدد|المحدد|العنصر|العنصر المحدد|السطر|الخط|الكلام|this|that|it|text|selected|selection|block|item|line|font)$/i.test(
    h,
  );
}

function normalizeSearchStr(s: string): string {
  return toWesternDigits(s)
    .replace(/[:：]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\bال([\p{L}]{2,})/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function findBestTargetBlock(
  queryHint: string,
  blocks: TextBlock[],
  selectedBlock: TextBlock | null,
): TextBlock | null {
  if (blocks.length === 0) return null;

  if (isGenericTargetHint(queryHint)) {
    return selectedBlock ?? (blocks.length === 1 ? blocks[0] : null);
  }

  const qNorm = normalizeSearchStr(queryHint);

  // 1. Specific receipt-total matching
  if (/المجموع|الاجمالي|الإجمالي|مجموع|إجمالي|اجمالي|total/i.test(queryHint)) {
    const numCandidates = blocks.filter((b) => /\d|[٠-٩]/.test(b.text) && b.text.length <= 24);
    const labelBlock = blocks.find((b) => /المجموع|الاجمالي|الإجمالي|مجموع|total/i.test(b.text));
    if (labelBlock && numCandidates.length > 0) {
      const sorted = [...numCandidates]
        .filter((b) => b.id !== labelBlock.id)
        .sort((a, b) => {
          const da = Math.hypot(a.box.x - labelBlock.box.x, (a.box.y - labelBlock.box.y) * 1.4);
          const db = Math.hypot(b.box.x - labelBlock.box.x, (b.box.y - labelBlock.box.y) * 1.4);
          return da - db;
        });
      if (sorted[0]) return sorted[0];
    }
    const formattedNums = numCandidates.filter((b) => /[\d٠-٩][,،.][\d٠-٩]{2,}/.test(b.text));
    if (formattedNums.length > 0) {
      return [...formattedNums].sort((a, b) => b.box.y - a.box.y)[0];
    }
    if (labelBlock) return labelBlock;
    return null;
  }

  // 2. Exact / substring / token-overlap match inside All-tab blocks
  if (qNorm.length >= 2) {
    const exact = blocks.find((b) => normalizeSearchStr(b.text) === qNorm || normalizeSearchStr(b.originalText) === qNorm);
    if (exact) return exact;

    const labelBlock = blocks.find((b) => {
      const bn = normalizeSearchStr(b.text);
      const bo = normalizeSearchStr(b.originalText);
      return (
        (bn.length >= 2 && (bn.includes(qNorm) || qNorm.includes(bn))) ||
        (bo.length >= 2 && (bo.includes(qNorm) || qNorm.includes(bo)))
      );
    });
    if (labelBlock) {
      // If block looks like a short "label :" and there is a nearby value on same row or right below, prefer value
      const lbText = labelBlock.text.trim();
      if (lbText.endsWith(':') || lbText.endsWith('：') || lbText.split(/\s+/).length <= 2) {
        const sameRowOrBelow = blocks
          .filter((b) => b.id !== labelBlock.id)
          .filter((b) => {
            const dy = b.box.y - labelBlock.box.y;
            return (
              (Math.abs(dy) < Math.max(labelBlock.box.h, 0.02) && b.box.x < labelBlock.box.x) ||
              (dy > 0 && dy < 0.08 && Math.abs(b.box.x - labelBlock.box.x) < 0.16)
            );
          })
          .sort(
            (a, b) =>
              Math.hypot(a.box.x - labelBlock.box.x, a.box.y - labelBlock.box.y) -
              Math.hypot(b.box.x - labelBlock.box.x, b.box.y - labelBlock.box.y),
          );
        if (sameRowOrBelow[0] && /[:：]$/.test(lbText)) {
          return sameRowOrBelow[0];
        }
      }
      return labelBlock;
    }

    // Check if query shares significant words with any block
    const qTokens = qNorm.split(' ').filter((t) => t.length >= 2);
    if (qTokens.length > 0) {
      let bestBlock: TextBlock | null = null;
      let bestScore = 0;
      for (const b of blocks) {
        const bn = normalizeSearchStr(b.text);
        let hits = 0;
        for (const tok of qTokens) {
          if (bn.includes(tok)) hits++;
        }
        const score = hits / qTokens.length;
        if (hits >= 1 && score > bestScore) {
          bestScore = score;
          bestBlock = b;
        }
      }
      if (bestBlock) return bestBlock;
    }
  }

  // Specific query was NOT found in All-tab blocks — never silently edit an unrelated block
  return null;
}

/**
 * Pure zero-AI command interpreter + local pixel auto-matcher.
 * Runs 100% locally in-browser at $0 cost.
 */
export function runLocalRuleEdit({
  message,
  selectedBlock,
  pageBlocks,
  baseCanvas,
  pageHeightPt,
  memory,
  isPartialSelection = false,
}: {
  message: string;
  selectedBlock: TextBlock | null;
  pageBlocks: TextBlock[];
  baseCanvas: HTMLCanvasElement | null;
  pageHeightPt: number;
  memory?: AiMemoryState;
  isPartialSelection?: boolean;
}): LocalCommandResult {
  const msg = message.trim();
  if (!msg) {
    return { applied: false, reply: 'يرجى كتابة الأمر المطلوب.' };
  }
  if (pageBlocks.length === 0) {
    return {
      applied: false,
      reply: 'لم يتم اكتشاف نصوص في الصفحة بعد. اضغط على «مسح الصفحة» أو «تحديد منطقة» أولاً.',
    };
  }

  // 1. Reset / Restore original
  if (/استعد|استعادة|ارجع|أرجع|الأصل|الاصلي|reset|revert|restore/i.test(msg) && !/طابق|مطابقة|match/i.test(msg)) {
    const target = selectedBlock ?? pageBlocks[0];
    if (!target) {
      return { applied: false, reply: 'يرجى تحديد النص المراد استعادته أولاً.' };
    }
    return {
      applied: true,
      revert: true,
      targetBlockId: target.id,
      reply: 'تمت استعادة النص والتنسيق الأصلي محلياً.',
    };
  }

  // 2. Local Pixel Auto-Match (zero-AI visual calibration using Canvas forensics + memory)
  if (/طابق|مطابقة|تلقائي|عدّل الشكل|match|calibrate/i.test(msg) && !/غي[ّ]?ر\s+|بد[ّ]?ل\s+/i.test(msg)) {
    const target = selectedBlock ?? pageBlocks.find((b) => b.text !== b.originalText) ?? pageBlocks[0];
    if (!target) {
      return { applied: false, reply: 'يرجى تحديد النص المراد مطابقته أولاً.' };
    }
    if (!baseCanvas) {
      return { applied: false, reply: 'تعذر الوصول إلى صورة الصفحة للمطابقة.' };
    }

    const metricsBox = target.originalBox ?? target.box;
    const sampled = sampleBlockPixels(baseCanvas, metricsBox);
    const wholePaperCtx = buildWholePaperContext(baseCanvas, pageBlocks, pageHeightPt);
    const resolvedFont = resolveFontWithWholePaper(
      target.text || target.originalText,
      target.style.fontCategory,
      sampled.isPhotoOrScan,
      wholePaperCtx,
    );

    const calibrated = autoCalibrateStyleToOriginal(
      baseCanvas,
      metricsBox,
      target.originalText || target.text,
      resolvedFont.fontFamily,
      target.style.fontWeight,
      target.style.italic,
      sampled.avgBg,
      sampled.detectedAngleDeg,
      pageHeightPt,
      sampled.isPhotoOrScan,
    );

    const candidateBlock: TextBlock = {
      ...target,
      style: {
        ...target.style,
        fontFamily: resolvedFont.fontFamily,
        fontCategory: resolvedFont.fontCategory,
        fontSizePt: calibrated.fontSizePt,
        fontWeight: calibrated.fontWeight,
        letterSpacingPt: calibrated.letterSpacingPt,
      },
    };
    const [harmonized] = harmonizeBlocksWithWholePaper([candidateBlock], baseCanvas, pageHeightPt, {
      existingBlocks: pageBlocks.filter((b) => b.id !== target.id),
      preserveExplicitAlign: false,
    });

    const changes: Record<string, any> = {
      fontFamily: harmonized.style.fontFamily,
      fontSizePt: harmonized.style.fontSizePt,
      fontWeight: harmonized.style.fontWeight,
      align: harmonized.style.align,
      letterSpacingPt: harmonized.style.letterSpacingPt,
      color: sampled.inkHex,
      opacity: sampled.inkOpacity,
      rotationDeg: Number(sampled.detectedAngleDeg.toFixed(2)),
    };

    if (sampled.isPhotoOrScan) {
      changes.blurPx = Number(Math.max(sampled.estimatedBlurPx, 0.14).toFixed(2));
      changes.grainStrength = Number(Math.max(0.45, Math.min(0.85, sampled.grainStdDev / 10)).toFixed(2));
    }

    // Apply learned script average bias cleanly when available
    if (memory && memory.totalLearnedEdits > 0) {
      const bucket = containsArabic(target.text) ? memory.byScript.arabic : memory.byScript.digits;
      if (bucket && bucket.sampleCount >= 2) {
        changes.fontWeight = clamp(Math.round(bucket.avgWeight / 100) * 100, 300, 800);
      }
    }

    return {
      applied: true,
      targetBlockId: target.id,
      changes,
      reply: 'تمت المطابقة المحلية من منظور الورقة الكاملة (نوع الخط، الحجم، المحاذاة، ولون الحبر بدون AI).',
    };
  }

  // 3. Explicit text replacement patterns (Arabic & English)
  // e.g. "غير المجموع الى 600,000" / "غير 2024 إلى 2026" / "غيره الى ..." / "change 2024 to 2026" / "اكتب: ..."
  let replaceTargetHint = '';
  let newTextRaw = '';

  const arPronounReplaceMatch = msg.match(
    /^(?:غي[ّ]?ر(?:ه|ها)|بد[ّ]?ل(?:ه|ها)|عد[ّ]?ل(?:ه|ها)|حو[ّ]?ل(?:ه|ها))\s+(?:إلى|الى|لـ|ل|بـ|ب)\s+(.+)$/i,
  );
  const arReplaceMatch = msg.match(
    /(?:غي[ّ]?ر|تغيير|بد[ّ]?ل|تبديل|عد[ّ]?ل|تعديل|حو[ّ]?ل|حط|سو[ّ]?ي)\s+(.+?)\s+(?:إلى|الى|لـ|ل|بـ|ب)\s+(.+)$/i,
  );
  const arDirectSetMatch = msg.match(
    /(?:اجعل|خل[ّ]?ي|خلي|حط)\s+(.+?)\s+([\d٠-٩.,/+\-]+(?:\s*(?:الف|ألف))?|"[^"]+"|'[^']+')$/i,
  );
  const enReplaceMatch = msg.match(/(?:change|replace|set|update)\s+(.+?)\s+(?:to|with|->)\s+(.+)$/i);
  const writeMatch = msg.match(/(?:اكتب|اجعل النص|write|text)\s*[:：]?\s+(.+)$/i);

  if (arPronounReplaceMatch) {
    replaceTargetHint = 'هذا';
    newTextRaw = arPronounReplaceMatch[1].trim();
  } else if (arReplaceMatch) {
    replaceTargetHint = arReplaceMatch[1].trim();
    newTextRaw = arReplaceMatch[2].trim();
  } else if (arDirectSetMatch) {
    replaceTargetHint = arDirectSetMatch[1].trim();
    newTextRaw = arDirectSetMatch[2].trim();
  } else if (enReplaceMatch) {
    replaceTargetHint = enReplaceMatch[1].trim();
    newTextRaw = enReplaceMatch[2].trim();
  } else if (writeMatch) {
    replaceTargetHint = 'هذا';
    newTextRaw = writeMatch[1].trim();
  }

  if (newTextRaw) {
    // Strip trailing helper phrases like "وطابق الخط"
    newTextRaw = newTextRaw.replace(/\s+(?:وطابق|مع مطابقة|و طابق).*$/i, '').trim();
    const target = findBestTargetBlock(replaceTargetHint, pageBlocks, selectedBlock);
    if (!target) {
      return {
        applied: false,
        reply: buildSelectContentPrompt(msg, isPartialSelection),
      };
    }

    // Preserve target digit script (Arabic-Indic vs Western) when user enters plain numbers
    let finalText = newTextRaw.replace(/^["'«»]|["'«»]$/g, '');
    if (usesArabicIndicDigits(target.originalText) && /^\s*[\d,./+\-]+\s*$/.test(finalText)) {
      finalText = toArabicIndicDigits(finalText);
    }

    // Expand shorthand like "600 الف" or "600 ألف" when replacing a formatted number like "٣٧٧,١٥٠"
    const thousandMatch = finalText.match(/^([\d٠-٩]+)\s*(?:الف|ألف|thousand)$/i);
    if (thousandMatch && /[\d٠-٩][,،.][\d٠-٩]{3}/.test(target.originalText)) {
      const baseNum = toWesternDigits(thousandMatch[1]);
      const formatted = `${baseNum},000`;
      finalText = usesArabicIndicDigits(target.originalText) ? toArabicIndicDigits(formatted) : formatted;
    }

    const dir = detectDirection(finalText);
    return {
      applied: true,
      targetBlockId: target.id,
      changes: {
        text: finalText,
        direction: dir,
      },
      reply: `تم تغيير النص محلياً إلى «${finalText}» (بدون AI).`,
    };
  }

  // 4. Typography & Style rule parser (size, weight, color, spacing, tilt, position)
  // First check if the user named a specific target inside the style command (e.g. "لون المجموع أحمر")
  let target: TextBlock | null = selectedBlock ?? (pageBlocks.length === 1 ? pageBlocks[0] : null);
  const styleNamedMatch = msg.match(
    /(?:خط|لون|حجم|محاذاة|مقاس)\s+(?!الخط|اللون|الحجم)([^\s]+(?:\s+[^\s]+)?)/i,
  );
  if (styleNamedMatch) {
    const candidateHint = styleNamedMatch[1]
      .replace(/\s*(?:أحمر|احمر|أزرق|ازرق|أسود|اسود|أخضر|اخضر|كبير|صغير|أكبر|أصغر|عريض|نحيف|\d+).*$/i, '')
      .trim();
    if (candidateHint && !isGenericTargetHint(candidateHint)) {
      const matched = findBestTargetBlock(candidateHint, pageBlocks, selectedBlock);
      if (!matched) {
        return {
          applied: false,
          reply: buildSelectContentPrompt(msg, isPartialSelection),
        };
      }
      target = matched;
    }
  }
  if (!target) {
    return {
      applied: false,
      reply: buildSelectContentPrompt(msg, isPartialSelection),
    };
  }

  const changes: Record<string, any> = {};

  // Explicit font size number ("حجم 16" or "size 14")
  const explicitSize = msg.match(/(?:حجم|مقاس|size)\s*[:：]?\s*(\d+(?:\.\d+)?)/i);
  if (explicitSize) {
    changes.fontSizePt = Number(clamp(parseFloat(explicitSize[1]), 5, 120).toFixed(1));
  } else if (/كب[ّ]?ر|أكبر|اكبر|bigger|larger/i.test(msg)) {
    changes.fontSizePt = Number(clamp(target.style.fontSizePt + 1.5, 5, 120).toFixed(1));
  } else if (/صغ[ّ]?ر|أصغر|اصغر|smaller/i.test(msg)) {
    changes.fontSizePt = Number(clamp(target.style.fontSizePt - 1.5, 5, 120).toFixed(1));
  }

  // Weight
  if (/أعرض|اعرض|أسمك|اسمك|عريض|سميك|bolder|bold/i.test(msg)) {
    changes.fontWeight = clamp(target.style.fontWeight + 100, 300, 800);
  } else if (/أنحف|انحف|أرفع|ارفع|خفيف|نحيف|thinner|lighter/i.test(msg)) {
    changes.fontWeight = clamp(target.style.fontWeight - 100, 300, 800);
  }

  // Color
  const hexMatch = msg.match(/#[0-9a-fA-F]{6}/);
  if (hexMatch) {
    changes.color = hexMatch[0].toLowerCase();
  } else if (/أغمق|اغمق|darker/i.test(msg)) {
    changes.color = '#111111';
    changes.opacity = Number(clamp(target.style.opacity + 0.12, 0.3, 1).toFixed(2));
  } else if (/أفتح|افتح|lighter color|faded/i.test(msg)) {
    changes.opacity = Number(clamp(target.style.opacity - 0.12, 0.3, 1).toFixed(2));
  } else {
    for (const [re, hex] of ARABIC_COLOR_MAP) {
      if (re.test(msg)) {
        changes.color = hex;
        break;
      }
    }
  }

  // Alignment
  if (/محاذاة\s*يمين|لليمين|align right/i.test(msg) && !/حر[ّ]?ك|إزاحة|ازاحة|nudge/i.test(msg)) {
    changes.align = 'right';
  } else if (/محاذاة\s*يسار|لليسار|align left/i.test(msg) && !/حر[ّ]?ك|إزاحة|ازاحة|nudge/i.test(msg)) {
    changes.align = 'left';
  } else if (/توسيط|وسط|center/i.test(msg)) {
    changes.align = 'center';
  }

  // Position nudge
  if (/حر[ّ]?ك|إزاحة|ازاحة|انقل|nudge|move/i.test(msg)) {
    if (/يمين|right/i.test(msg)) changes.offsetXPt = Number(clamp(target.offsetXPt + 2, -40, 40).toFixed(1));
    if (/يسار|left/i.test(msg)) changes.offsetXPt = Number(clamp(target.offsetXPt - 2, -40, 40).toFixed(1));
    if (/فوق|أعلى|اعلى|up/i.test(msg)) changes.offsetYPt = Number(clamp(target.offsetYPt - 2, -40, 40).toFixed(1));
    if (/تحت|أسفل|اسفل|down/i.test(msg)) changes.offsetYPt = Number(clamp(target.offsetYPt + 2, -40, 40).toFixed(1));
  }

  // Spacing
  if (/باعد|تباعد أكثر|spread/i.test(msg)) {
    changes.letterSpacingPt = Number(clamp(target.style.letterSpacingPt + 0.4, -4, 8).toFixed(2));
  } else if (/قر[ّ]?ب|تقارب|أضيق|tighter/i.test(msg)) {
    changes.letterSpacingPt = Number(clamp(target.style.letterSpacingPt - 0.4, -4, 8).toFixed(2));
  }

  // Straighten / tilt
  if (/مستقيم|عد[ّ]?ل الميل|صفر الميل|straighten/i.test(msg)) {
    changes.rotationDeg = 0;
  }

  // Sharpness / blur
  if (/أنعم|انعم|نعومة|blur/i.test(msg)) {
    changes.blurPx = Number(clamp(target.style.blurPx + 0.15, 0, 1.5).toFixed(2));
  } else if (/أوضح|اوضح|حاد|sharp/i.test(msg)) {
    changes.blurPx = Number(clamp(target.style.blurPx - 0.15, 0, 1.5).toFixed(2));
  }

  if (Object.keys(changes).length === 0) {
    return {
      applied: false,
      reply:
        'في الوضع المحلي (بدون AI) جرّب أوامر مثل: «غيّر ... إلى ...» أو «طابق» أو «كبر / صغر الخط» أو «أنحف / أعرض» أو «أغمق»، أو استخدم المحرر اليدوي على اليمين.',
    };
  }

  return {
    applied: true,
    targetBlockId: target.id,
    changes,
    reply: 'تم تنفيذ التعديل محلياً بالمكتبات (بدون AI · تكلفة 0).',
  };
}
