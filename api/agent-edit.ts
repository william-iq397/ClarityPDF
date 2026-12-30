import { GoogleGenAI } from '@google/genai';

export const config = {
  maxDuration: 60,
};

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/webm;codecs=opus',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'audio/ogg;codecs=opus',
]);

const VALID_FONT_IDS = new Set([
  'dm-sans',
  'arial-helvetica',
  'plus-jakarta',
  'source-serif',
  'times-serif',
  'lora',
  'ibm-plex-mono',
  'courier-new',
  'ibm-plex-arabic',
  'noto-sans-arabic',
  'cairo',
  'tajawal',
  'readex-pro',
  'amiri',
  'noto-naskh-arabic',
]);

const AGENT_SCHEMA = {
  type: 'object',
  properties: {
    transcript: {
      type: 'string',
      description: 'If audio was provided, exact verbatim transcription of what the user said (Arabic or English). Empty otherwise.',
    },
    reply: {
      type: 'string',
      description: 'Short, helpful confirmation describing what you changed or checked. Reply in Arabic if user wrote/spoke Arabic, English otherwise.',
    },
    targetBlockId: {
      type: 'string',
      description: 'ID of the block to modify (use selectedBlock.id if provided, or find the matching ID from pageBlocks). Omit if no edit requested.',
    },
    revert: {
      type: 'boolean',
      description: 'Set true if the user asked to reset/restore the original text.',
    },
    changes: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        fontFamily: { type: 'string' },
        fontSizePt: { type: 'number' },
        fontWeight: { type: 'number' },
        italic: { type: 'boolean' },
        color: { type: 'string' },
        align: { type: 'string', enum: ['left', 'center', 'right'] },
        direction: { type: 'string', enum: ['ltr', 'rtl'] },
        letterSpacingPt: { type: 'number' },
        rotationDeg: { type: 'number' },
        opacity: { type: 'number' },
        blurPx: { type: 'number' },
        grainStrength: { type: 'number' },
        offsetXPt: { type: 'number' },
        offsetYPt: { type: 'number' },
        fitMode: { type: 'string', enum: ['auto', 'keep-size'] },
      },
    },
  },
  required: ['reply'],
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeMime(raw: string): string {
  const base = raw.split(';')[0].trim().toLowerCase();
  if (base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
  if (base === 'audio/mp3') return 'audio/mpeg';
  return base;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface VercelReq {
  method?: string;
  body?: any;
}

interface VercelRes {
  status: (code: number) => VercelRes;
  json: (payload: unknown) => void;
}

export default async function handler(req: VercelReq, res: VercelRes) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is missing. Configure it in Vercel Project Settings → Environment Variables.',
      });
      return;
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body ?? {});
    const {
      message,
      audioBase64,
      audioMimeType,
      selectedBlock,
      pageBlocks,
      beforeImageBase64,
      afterImageBase64,
      learnedProfile,
    } = body;

    const hasText = typeof message === 'string' && message.trim().length > 0;
    const hasAudio =
      typeof audioBase64 === 'string' &&
      audioBase64.length > 20 &&
      typeof audioMimeType === 'string' &&
      (ALLOWED_AUDIO_MIMES.has(audioMimeType.toLowerCase()) ||
        ALLOWED_AUDIO_MIMES.has(normalizeMime(audioMimeType)));

    if (!hasText && !hasAudio) {
      res.status(400).json({ error: 'يرجى إرسال رسالة نصية أو صوتية.' });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const inputParts: any[] = [];

    if (typeof beforeImageBase64 === 'string' && beforeImageBase64.length > 40) {
      inputParts.push({ type: 'text', text: 'IMAGE 1 = BEFORE (ORIGINAL unmodified PDF region):' });
      inputParts.push({
        type: 'image',
        mime_type: 'image/jpeg',
        data: beforeImageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, ''),
      });
    }

    if (typeof afterImageBase64 === 'string' && afterImageBase64.length > 40) {
      inputParts.push({ type: 'text', text: 'IMAGE 2 = AFTER (CURRENT edited preview region):' });
      inputParts.push({
        type: 'image',
        mime_type: 'image/jpeg',
        data: afterImageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, ''),
      });
    }

    if (hasAudio) {
      const cleanAudio = audioBase64.replace(/^data:audio\/[a-zA-Z0-9.+;=_-]+;base64,/, '');
      inputParts.push({
        type: 'audio',
        mime_type: normalizeMime(audioMimeType),
        data: cleanAudio,
      });
    }

    const contextSummary = JSON.stringify({
      selectedBlock: selectedBlock ?? null,
      pageBlocks: Array.isArray(pageBlocks) ? pageBlocks.slice(0, 80) : [],
      availableFonts: Array.from(VALID_FONT_IDS),
      userLearnedMemory: learnedProfile && typeof learnedProfile === 'object' ? learnedProfile : null,
    });

    inputParts.push({
      type: 'text',
      text: `CURRENT DOCUMENT CONTEXT:\n${contextSummary}\n\nUSER REQUEST:\n${
        hasText ? message.trim() : '(Listen to the attached voice message in Arabic or English and execute it accurately.)'
      }`,
    });

    const systemInstruction = `You are a precision PDF typography & visual retouching agent inside ClarityPDF.
You understand BOTH Arabic and English (typed or spoken voice messages). ALWAYS reply in the same language the user used.
Your job:
1. USE LEARNED USER MEMORY FIRST (never start from zero when "userLearnedMemory" is present):
   - Follow "userLearnedMemory.scriptPreferences" for the matching script ("arabic", "digits", "latin", "mixed") as your smart starting baseline (preferredFont, avgWeight, avgBlurPx, avgGrainStrength, avgOpacity, avgLetterSpacingPt, avgOffsetXPt/avgOffsetYPt).
   - Explicitly avoid repeating mistakes listed in "userLearnedMemory.recentAiCorrections" (for example, if the user previously corrected fontWeight from 500 to 400 or fontFamily from amiri to noto-naskh-arabic, respect that learned preference unless the BEFORE image clearly demands otherwise).
   - Honor "userLearnedMemory.userStylePreferences" and reference "userLearnedMemory.recentExamples".
2. If the user asks to change text/numbers (e.g. "change 2024 to 2026", "غيّر التاريخ إلى ٢٠٢٦"), set targetBlockId and changes.text accurately (preserving Arabic-Indic digits ٠-٩ vs Western 0-9 as requested).
3. Whenever IMAGE 1 (BEFORE/ORIGINAL) and IMAGE 2 (AFTER/CURRENT) are provided, CAREFULLY compare them pixel-by-pixel like an expert print retoucher:
   - Stroke thickness (fontWeight: 300/400/500/600/700 — use 300 or 400 if AFTER looks thicker/bolder than BEFORE!)
   - Font shape (fontFamily: prefer "noto-naskh-arabic" or "noto-sans-arabic" or "ibm-plex-arabic" or "tajawal" for smoother even Arabic digits; "amiri" only if BEFORE has tall classical flared Naskh wedges; "times-serif", "source-serif", "arial-helvetica", "dm-sans", "ibm-plex-mono" for Latin)
   - Ink darkness / contrast (color hex like "#0b0b09" or "#11120e" if AFTER looks faded/gray compared to BEFORE; opacity: 0.35..1)
   - Glyph size (fontSizePt: adjust precisely by ±0.3 to ±2pt if AFTER is taller/shorter than BEFORE)
   - Letter spacing (letterSpacingPt: negative like -0.3 to -1.5 if AFTER digits are too spread out, positive if too cramped — NEVER add letterSpacing on joined Arabic letters!)
   - Baseline / horizontal shift (offsetXPt / offsetYPt in PDF points: nudge carefully so AFTER lines up with adjacent words like "الاول")
   - Tilt / skew angle (rotationDeg: match the slope of the neighboring original line in degrees, e.g. 0, 1.5, 2.5, -1.5)
   - Edge sharpness vs scan softness (blurPx: 0 to 0.8; lower if AFTER looks muddier/blurrier than BEFORE)
   - Paper grain blend (grainStrength: 0 to 1)
4. Return ONLY valid properties you actually want to change inside "changes". Do NOT touch unrelated fields.
5. Keep "reply" brief, direct, and friendly (1–2 sentences). If audio was sent, put the exact transcription in "transcript".`;

    const interaction = await withTimeout(
      ai.interactions.create({
        model: 'gemini-3.5-flash-lite',
        system_instruction: systemInstruction,
        input: inputParts,
        generation_config: {
          thinking_level: 'minimal',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: AGENT_SCHEMA,
        },
        store: false,
      }),
      20000,
      'انتهت مهلة المساعد الذكي. يرجى المحاولة بطلب أقصر.',
    );

    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      res.status(502).json({ error: 'لم يرجع المساعد أي رد. يرجى المحاولة مرة أخرى.' });
      return;
    }

    const parsed = JSON.parse(rawText);
    const changes: Record<string, any> = {};
    if (parsed.changes && typeof parsed.changes === 'object') {
      const c = parsed.changes;
      if (typeof c.text === 'string') changes.text = c.text;
      if (typeof c.fontFamily === 'string' && VALID_FONT_IDS.has(c.fontFamily)) {
        changes.fontFamily = c.fontFamily;
      }
      if (typeof c.fontSizePt === 'number' && Number.isFinite(c.fontSizePt)) {
        changes.fontSizePt = Number(clamp(c.fontSizePt, 5, 120).toFixed(1));
      }
      if (typeof c.fontWeight === 'number' && Number.isFinite(c.fontWeight)) {
        changes.fontWeight = clamp(Math.round(c.fontWeight / 100) * 100, 300, 800);
      }
      if (typeof c.italic === 'boolean') changes.italic = c.italic;
      if (typeof c.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.color.trim())) {
        changes.color = c.color.trim().toLowerCase();
      }
      if (c.align === 'left' || c.align === 'center' || c.align === 'right') changes.align = c.align;
      if (c.direction === 'ltr' || c.direction === 'rtl') changes.direction = c.direction;
      if (typeof c.letterSpacingPt === 'number' && Number.isFinite(c.letterSpacingPt)) {
        changes.letterSpacingPt = Number(clamp(c.letterSpacingPt, -4, 8).toFixed(2));
      }
      if (typeof c.rotationDeg === 'number' && Number.isFinite(c.rotationDeg)) {
        changes.rotationDeg = Number(clamp(c.rotationDeg, -45, 45).toFixed(2));
      }
      if (typeof c.opacity === 'number' && Number.isFinite(c.opacity)) {
        changes.opacity = Number(clamp(c.opacity, 0.3, 1).toFixed(2));
      }
      if (typeof c.blurPx === 'number' && Number.isFinite(c.blurPx)) {
        changes.blurPx = Number(clamp(c.blurPx, 0, 1.5).toFixed(2));
      }
      if (typeof c.grainStrength === 'number' && Number.isFinite(c.grainStrength)) {
        changes.grainStrength = Number(clamp(c.grainStrength, 0, 1).toFixed(2));
      }
      if (typeof c.offsetXPt === 'number' && Number.isFinite(c.offsetXPt)) {
        changes.offsetXPt = Number(clamp(c.offsetXPt, -40, 40).toFixed(1));
      }
      if (typeof c.offsetYPt === 'number' && Number.isFinite(c.offsetYPt)) {
        changes.offsetYPt = Number(clamp(c.offsetYPt, -40, 40).toFixed(1));
      }
      if (c.fitMode === 'auto' || c.fitMode === 'keep-size') changes.fitMode = c.fitMode;
    }

    res.status(200).json({
      transcript: typeof parsed.transcript === 'string' ? parsed.transcript.trim() : undefined,
      reply: typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : 'تم التحديث.',
      targetBlockId: typeof parsed.targetBlockId === 'string' ? parsed.targetBlockId : undefined,
      revert: Boolean(parsed.revert),
      changes: Object.keys(changes).length > 0 ? changes : undefined,
    });
  } catch (err: any) {
    const status = err?.status || err?.statusCode;
    const msg = String(err?.message || '');
    if (msg.toLowerCase().includes('timed out') || msg.includes('مهلة')) {
      res.status(504).json({ error: 'انتهت مهلة المساعد الذكي. يرجى المحاولة مرة أخرى.' });
      return;
    }
    if (status === 400 || status === 403) {
      res.status(status).json({
        error: 'تم رفض الطلب. يرجى التحقق من إعداد مفتاح GEMINI_API_KEY.',
      });
      return;
    }
    if (status === 429) {
      res.status(429).json({ error: 'تم الوصول إلى حد الاستخدام المؤقت. يرجى المحاولة بعد قليل.' });
      return;
    }
    res.status(500).json({ error: msg || 'تعذر تنفيذ طلب المساعد الذكي.' });
  }
}
