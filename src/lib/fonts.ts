import type { FontCategory, FontOption, TextDirection } from '../types/pdf';

export const FONT_OPTIONS: FontOption[] = [
  // Latin Sans
  {
    id: 'dm-sans',
    label: 'DM Sans (عصري نظيف)',
    cssFamily: '"DM Sans", Arial, Helvetica, sans-serif',
    script: 'both',
    category: 'sans',
  },
  {
    id: 'arial-helvetica',
    label: 'Arial / Helvetica',
    cssFamily: 'Arial, Helvetica, "Liberation Sans", sans-serif',
    script: 'both',
    category: 'sans',
  },
  {
    id: 'plus-jakarta',
    label: 'Plus Jakarta Sans',
    cssFamily: '"Plus Jakarta Sans", Arial, sans-serif',
    script: 'latin',
    category: 'sans',
  },
  // Latin Serif
  {
    id: 'source-serif',
    label: 'Source Serif (تحريري)',
    cssFamily: '"Source Serif 4", Georgia, "Times New Roman", serif',
    script: 'latin',
    category: 'serif',
  },
  {
    id: 'times-serif',
    label: 'Times New Roman',
    cssFamily: '"Times New Roman", Times, Georgia, serif',
    script: 'both',
    category: 'serif',
  },
  {
    id: 'lora',
    label: 'Lora (كلاسيكي)',
    cssFamily: '"Lora", Georgia, serif',
    script: 'latin',
    category: 'serif',
  },
  // Latin Mono
  {
    id: 'ibm-plex-mono',
    label: 'IBM Plex Mono',
    cssFamily: '"IBM Plex Mono", "Courier New", Courier, monospace',
    script: 'latin',
    category: 'mono',
  },
  {
    id: 'courier-new',
    label: 'Courier New',
    cssFamily: '"Courier New", Courier, monospace',
    script: 'latin',
    category: 'mono',
  },
  // Arabic Modern Sans
  {
    id: 'ibm-plex-arabic',
    label: 'IBM Plex Arabic',
    cssFamily: '"IBM Plex Sans Arabic", "Noto Sans Arabic", Arial, sans-serif',
    script: 'arabic',
    category: 'arabic_sans',
  },
  {
    id: 'noto-sans-arabic',
    label: 'Noto Sans Arabic',
    cssFamily: '"Noto Sans Arabic", "IBM Plex Sans Arabic", Arial, sans-serif',
    script: 'arabic',
    category: 'arabic_sans',
  },
  {
    id: 'cairo',
    label: 'Cairo (عربي عصري)',
    cssFamily: '"Cairo", "Noto Sans Arabic", Arial, sans-serif',
    script: 'arabic',
    category: 'arabic_sans',
  },
  {
    id: 'tajawal',
    label: 'Tajawal (عربي ناعم)',
    cssFamily: '"Tajawal", "Noto Sans Arabic", Arial, sans-serif',
    script: 'arabic',
    category: 'arabic_sans',
  },
  {
    id: 'readex-pro',
    label: 'Readex Pro (عناوين)',
    cssFamily: '"Readex Pro", "Cairo", sans-serif',
    script: 'arabic',
    category: 'arabic_display',
  },
  // Arabic Traditional / Official Naskh
  {
    id: 'amiri',
    label: 'Amiri (نسخ رسمي)',
    cssFamily: '"Amiri", "Noto Naskh Arabic", "Traditional Arabic", serif',
    script: 'arabic',
    category: 'arabic_naskh',
  },
  {
    id: 'noto-naskh-arabic',
    label: 'Noto Naskh Arabic',
    cssFamily: '"Noto Naskh Arabic", "Amiri", "Traditional Arabic", serif',
    script: 'arabic',
    category: 'arabic_naskh',
  },
];

const ARABIC_CHAR_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_DIGITS_ONLY_REGEX = /^[\u0660-\u0669\u06F0-\u06F9\s/\-.:,،]+$/;
const ARABIC_LETTERS_REGEX = /[\u0621-\u064A\u066E-\u06D3\u06FA-\u06FC\uFB50-\uFDFF\uFE70-\uFEFF]/;

export function containsArabic(text: string): boolean {
  return ARABIC_CHAR_REGEX.test(text);
}

export function containsArabicLetters(text: string): boolean {
  return ARABIC_LETTERS_REGEX.test(text);
}

export function isPureArabicDigits(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && ARABIC_DIGITS_ONLY_REGEX.test(trimmed);
}

export function detectDirection(text: string): TextDirection {
  // Follow Unicode Bidi first-strong-letter paragraph direction:
  // Prevents mixed lines like "اسم الشركة : Al-Basra Trading Co." from flipping LTR when typing English letters,
  // and keeps pure numeric/date/hyphen tokens (e.g. "2026-12-01", "٢٠٢٦-١٢-٠١", "31010055") cleanly LTR.
  for (const ch of text) {
    if (ARABIC_LETTERS_REGEX.test(ch)) return 'rtl';
    if (/[A-Za-z]/.test(ch)) return 'ltr';
  }
  return 'ltr';
}

export function getFontCssFamily(fontId: string): string {
  const found = FONT_OPTIONS.find((f) => f.id === fontId);
  if (found) return found.cssFamily;
  return FONT_OPTIONS[0].cssFamily;
}

export function matchFontByCategory(
  category: FontCategory,
  text: string,
): { fontFamily: string; fontCategory: FontCategory } {
  const isArabic = containsArabic(text);

  if (isArabic) {
    switch (category) {
      case 'arabic_naskh':
      case 'serif':
        return { fontFamily: 'noto-naskh-arabic', fontCategory: 'arabic_naskh' };
      case 'arabic_display':
        return { fontFamily: 'readex-pro', fontCategory: 'arabic_display' };
      case 'arabic_sans':
      case 'sans':
      default:
        return { fontFamily: 'noto-sans-arabic', fontCategory: 'arabic_sans' };
    }
  }

  switch (category) {
    case 'serif':
      return { fontFamily: 'times-serif', fontCategory: 'serif' };
    case 'mono':
      return { fontFamily: 'ibm-plex-mono', fontCategory: 'mono' };
    case 'arabic_naskh':
      return { fontFamily: 'amiri', fontCategory: 'arabic_naskh' };
    case 'arabic_display':
      return { fontFamily: 'readex-pro', fontCategory: 'arabic_display' };
    case 'arabic_sans':
      return { fontFamily: 'noto-sans-arabic', fontCategory: 'arabic_sans' };
    case 'handwritten':
      return { fontFamily: 'lora', fontCategory: 'serif' };
    case 'sans':
    default:
      return { fontFamily: 'arial-helvetica', fontCategory: 'sans' };
  }
}

export function matchFontFromPdfName(
  rawFontName: string,
  text: string,
): { fontFamily: string; fontCategory: FontCategory; fontWeight: number; italic: boolean } {
  const lower = (rawFontName || '').toLowerCase();
  const isArabic = containsArabic(text);

  const isBold =
    lower.includes('bold') ||
    lower.includes('black') ||
    lower.includes('heavy') ||
    lower.includes('semibold') ||
    lower.includes('demi') ||
    lower.includes('medi') ||
    lower.includes('-bd') ||
    lower.endsWith('bd');
  const isLight = lower.includes('light') || lower.includes('thin');
  const italic = lower.includes('italic') || lower.includes('oblique') || lower.endsWith('it');

  const fontWeight = isBold ? 700 : isLight ? 300 : 400;

  if (isArabic) {
    if (lower.includes('cairo')) {
      return { fontFamily: 'cairo', fontCategory: 'arabic_sans', fontWeight, italic };
    }
    if (lower.includes('tajawal')) {
      return { fontFamily: 'tajawal', fontCategory: 'arabic_sans', fontWeight, italic };
    }
    if (lower.includes('plex')) {
      return { fontFamily: 'ibm-plex-arabic', fontCategory: 'arabic_sans', fontWeight, italic };
    }
    if (lower.includes('amiri')) {
      return { fontFamily: 'amiri', fontCategory: 'arabic_naskh', fontWeight, italic };
    }
    if (
      lower.includes('naskh') ||
      lower.includes('traditional') ||
      lower.includes('simplified') ||
      lower.includes('serif') ||
      lower.includes('times')
    ) {
      return { fontFamily: 'noto-naskh-arabic', fontCategory: 'arabic_naskh', fontWeight, italic };
    }
    return { fontFamily: 'noto-sans-arabic', fontCategory: 'arabic_sans', fontWeight, italic };
  }

  if (
    lower.includes('courier') ||
    lower.includes('mono') ||
    lower.includes('consolas') ||
    lower.includes('menlo')
  ) {
    return { fontFamily: 'courier-new', fontCategory: 'mono', fontWeight, italic };
  }

  if (
    lower.includes('times') ||
    lower.includes('georgia') ||
    lower.includes('garamond') ||
    lower.includes('cambria') ||
    lower.includes('serif') ||
    lower.includes('palatino') ||
    lower.includes('baskerville') ||
    lower.includes('minion') ||
    lower.includes('lora')
  ) {
    return { fontFamily: 'times-serif', fontCategory: 'serif', fontWeight, italic };
  }

  if (lower.includes('arial') || lower.includes('helvetica') || lower.includes('liberation') || lower.includes('calibri')) {
    return { fontFamily: 'arial-helvetica', fontCategory: 'sans', fontWeight, italic };
  }

  return { fontFamily: 'dm-sans', fontCategory: 'sans', fontWeight, italic };
}

/**
 * Ensures the requested font is actually loaded into document.fonts before canvas rendering.
 */
export async function ensureFontLoaded(fontId: string, weight = 400, italic = false): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  const cssFamily = getFontCssFamily(fontId);
  const stylePrefix = italic ? 'italic ' : '';
  try {
    await document.fonts.load(`${stylePrefix}${weight} 24px ${cssFamily}`);
  } catch {
    // Graceful fallback to loaded system fonts
  }
}

export function isGarbledArabicOrSparseText(texts: string[]): boolean {
  const joined = texts.join(' ').trim();
  if (joined.length < 18) return true;

  // Detect common broken PDF CID/ToUnicode mappings (replacement chars, Private Use Area, lots of control chars)
  let badChars = 0;
  for (let i = 0; i < joined.length; i++) {
    const code = joined.charCodeAt(i);
    if (code === 0xfffd || (code >= 0xe000 && code <= 0xf8ff) || (code < 0x20 && code !== 0x0a && code !== 0x09)) {
      badChars++;
    }
  }
  if (joined.length > 0 && badChars / joined.length > 0.04) {
    return true;
  }

  return false;
}
