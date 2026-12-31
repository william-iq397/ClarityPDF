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

const CHANGES_SCHEMA = {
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
};

const AGENT_SCHEMA = {
  type: 'object',
  properties: {
    transcript: {
      type: 'string',
      description: 'If audio was provided, exact verbatim transcription of what the user said (Arabic or English). Empty otherwise.',
    },
    reply: {
      type: 'string',
      description: 'Short, honest confirmation describing ONLY real edits included in targetBlockId/changes or edits[]. Reply in Arabic if user wrote/spoke Arabic, English otherwise.',
    },
    targetBlockId: {
      type: 'string',
      description: 'Exact ID from pageBlocks (or selectedBlock.id) for a single-block edit. Omit if using edits[] or if no valid match exists.',
    },
    revert: {
      type: 'boolean',
      description: 'Set true if the user asked to reset/restore the original text.',
    },
    changes: CHANGES_SCHEMA,
    edits: {
      type: 'array',
      description: 'Use when updating multiple related blocks in one request (for example: updating BOTH a receipt numeric total AND its written-out Arabic words line).',
      items: {
        type: 'object',
        properties: {
          targetBlockId: { type: 'string' },
          changes: CHANGES_SCHEMA,
        },
        required: ['targetBlockId', 'changes'],
      },
    },
  },
  required: ['reply'],
};

function sanitizeChanges(raw: any): Record<string, any> {
  const changes: Record<string, any> = {};
  if (!raw || typeof raw !== 'object') return changes;
  const c = raw;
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
  return changes;
}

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
      fullPageImageBase64,
      wholePaperSummary,
      learnedProfile,
      isPartialSelection,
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

    const safeBlocks = Array.isArray(pageBlocks) ? pageBlocks.slice(0, 120) : [];
    const validBlockIds = new Set<string>();
    for (const b of safeBlocks) {
      if (b && typeof b.id === 'string' && b.id) validBlockIds.add(b.id);
    }
    if (selectedBlock && typeof selectedBlock.id === 'string' && selectedBlock.id) {
      validBlockIds.add(selectedBlock.id);
    }

    // Hard honesty guard: never let the model pretend to edit an unscanned page with zero blocks
    if (validBlockIds.size === 0) {
      res.status(200).json({
        applied: false,
        reply: 'لم يتم اكتشاف نصوص في هذه الصفحة بعد. اضغط على «مسح الصفحة» أو استخدم «تحديد منطقة» أولاً ثم أعد الطلب.',
      });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const inputParts: any[] = [];

    if (typeof fullPageImageBase64 === 'string' && fullPageImageBase64.length > 40) {
      inputParts.push({
        type: 'text',
        text: 'IMAGE 0 = FULL PAGE OVERVIEW (the ENTIRE document page; dashed rectangle marks the active selection — use this WHOLE PAPER perspective to match font family, relative text size, weight, and left/center/right alignment with the rest of the paper!):',
      });
      inputParts.push({
        type: 'image',
        mime_type: 'image/jpeg',
        data: fullPageImageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, ''),
      });
    }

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
      pageBlocks: safeBlocks,
      wholePaperSummary: wholePaperSummary && typeof wholePaperSummary === 'object' ? wholePaperSummary : null,
      isPartialSelection: Boolean(isPartialSelection),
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
CRITICAL HONESTY & PARTIAL-SELECTION RULE:
- You can ONLY edit blocks whose exact "id" exists in "pageBlocks" or "selectedBlock".
- Check smartly whether the content the user wants to edit actually exists in "pageBlocks" (the "All / الكل" tab).
- If "isPartialSelection" is true (the user selected specific content without scanning the whole page) AND the user asks to edit a field, phrase, label, or number that does NOT exist in "pageBlocks":
  * DO NOT guess or modify an unrelated block from "pageBlocks"!
  * Omit "targetBlockId", "changes", and "edits".
  * Tell the user to select that content first and write the message again (Arabic: "هذا المحتوى غير موجود ضمن العناصر المحددة في تبويب «الكل». يرجى تحديد المحتوى أولاً ثم إعادة كتابة الرسالة." / English: "This content was not found in the All tab. Please select the content first and write your message again.").
- NEVER claim in "reply" that you modified, changed, or updated anything unless you actually output a valid existing "targetBlockId" with non-empty "changes" (or valid items in "edits[]", or revert=true).
Your job:
1. WHOLE-PAPER PERSPECTIVE FOR SIZE, FONT & ALIGNMENT (CRITICAL):
   - Always judge typography from the WHOLE PAPER (IMAGE 0 = FULL PAGE OVERVIEW + "wholePaperSummary" + peer blocks in "pageBlocks"), NEVER only from a tight zoomed box!
   - Never make edited text smaller than surrounding document lines of the same visual tier ("wholePaperSummary.medianBodyFontSizePt" or peer lines on the same row/section). If text gets slightly longer, keep its true peer fontSizePt (the renderer expands cleanly into surrounding blank paper!).
   - Match "fontFamily" to the document's dominant script font (e.g. "noto-naskh-arabic" / "amiri" for printed Naskh Arabic forms/receipts vs "noto-sans-arabic" / "cairo" for modern sans).
   - Set "align" ("left" | "center" | "right") based on where the text sits inside its table cell, column, or page margins on IMAGE 0 (e.g. centered headers/cell totals MUST use "center").
2. USE LEARNED USER MEMORY FIRST (when "userLearnedMemory" is present):
   - Follow "userLearnedMemory.scriptPreferences" for the matching script ("arabic", "digits", "latin", "mixed") as your smart starting baseline.
   - Avoid repeating mistakes listed in "userLearnedMemory.recentAiCorrections".
   - Honor "userLearnedMemory.userStylePreferences" and reference "userLearnedMemory.recentExamples".
3. TEXT / NUMBER EDITS:
   - Match the block's EXACT digit style (Arabic-Indic ٠-٩ vs Western 0-9).
   - If the user asks to change a receipt/invoice total (e.g. "غير المجموع الى 600 الف") AND both a numeric total block (e.g. "٣٧٧,١٥٠") AND a written-out Arabic words block (e.g. "فقط ثلاثمائة وسبعة وسبعون ألفاً...") exist in pageBlocks, use the "edits" array to update BOTH blocks consistently (e.g. "٦٠٠,٠٠٠" and "فقط ستمائة ألف دينار لاغير").
   - Otherwise, set "targetBlockId" and "changes" for a single block edit.
4. VISUAL MATCHING when IMAGE 0 (FULL PAGE), IMAGE 1 (BEFORE/ORIGINAL), and/or IMAGE 2 (AFTER/CURRENT) are provided:
   - Compare stroke thickness (fontWeight 300-700), fontFamily, align, color/opacity, fontSizePt (relative to peer lines on the full paper!), letterSpacingPt (NEVER add spacing on joined Arabic letters), offsetXPt/offsetYPt, rotationDeg, blurPx (0-0.8), grainStrength (0-1).
5. Return ONLY valid properties you actually want to change inside "changes". Do NOT touch unrelated fields.
6. Keep "reply" brief, honest, and friendly (1–2 sentences). If audio was sent, put the exact transcription in "transcript".`;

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

    const validatedEdits: Array<{ targetBlockId: string; changes: Record<string, any> }> = [];
    if (Array.isArray(parsed.edits)) {
      for (const item of parsed.edits) {
        if (!item || typeof item.targetBlockId !== 'string') continue;
        if (!validBlockIds.has(item.targetBlockId)) continue;
        const clean = sanitizeChanges(item.changes);
        if (Object.keys(clean).length > 0) {
          validatedEdits.push({ targetBlockId: item.targetBlockId, changes: clean });
        }
      }
    }

    const singleChanges = sanitizeChanges(parsed.changes);
    const singleTargetId =
      typeof parsed.targetBlockId === 'string' && validBlockIds.has(parsed.targetBlockId)
        ? parsed.targetBlockId
        : undefined;

    if (validatedEdits.length === 0 && singleTargetId && Object.keys(singleChanges).length > 0) {
      validatedEdits.push({ targetBlockId: singleTargetId, changes: singleChanges });
    }

    const isRevert = Boolean(parsed.revert && (singleTargetId || (selectedBlock && validBlockIds.has(selectedBlock.id))));
    const applied = isRevert || validatedEdits.length > 0;

    // Never return a fake success reply if no real block change was validated
    let reply = typeof parsed.reply === 'string' && parsed.reply.trim() ? parsed.reply.trim() : '';
    const isEn = hasText && !/[\u0600-\u06FF]/.test(message) && /[a-zA-Z]/.test(message);
    if (!applied && /(تم تعديل|قمت بتعديل|تم تغيير|قمت بتغيير|تم التحديث|updated|changed)/i.test(reply)) {
      reply = isEn
        ? 'This content was not found in the All tab. Please select the content first and write your message again.'
        : 'هذا المحتوى غير موجود ضمن العناصر المحددة في تبويب «الكل». يرجى تحديد المحتوى أولاً ثم إعادة كتابة الرسالة.';
    } else if (!applied && isPartialSelection && (!reply || !/(تحديد|select)/i.test(reply))) {
      reply = isEn
        ? 'This content was not found in the All tab. Please select the content first and write your message again.'
        : 'هذا المحتوى غير موجود ضمن العناصر المحددة في تبويب «الكل». يرجى تحديد المحتوى أولاً ثم إعادة كتابة الرسالة.';
    } else if (!reply) {
      reply = applied ? 'تم تطبيق التعديل.' : 'لم يتم إجراء أي تعديل.';
    }

    const rawUsage = (interaction as any)?.usage;
    const inputTokens = Number(rawUsage?.total_input_tokens ?? 0);
    const outputTokens = Number(rawUsage?.total_output_tokens ?? 0);
    const thoughtTokens = Number(rawUsage?.total_thought_tokens ?? 0);
    const cachedTokens = Number(rawUsage?.total_cached_tokens ?? 0);
    const totalTokens = Number(rawUsage?.total_tokens ?? inputTokens + outputTokens + thoughtTokens);

    res.status(200).json({
      transcript: typeof parsed.transcript === 'string' ? parsed.transcript.trim() : undefined,
      reply,
      applied,
      targetBlockId: validatedEdits[0]?.targetBlockId ?? singleTargetId,
      revert: isRevert,
      changes: validatedEdits[0]?.changes,
      edits: validatedEdits.length > 0 ? validatedEdits : undefined,
      tokenUsage: rawUsage
        ? {
            inputTokens,
            outputTokens,
            thoughtTokens,
            cachedTokens,
            totalTokens,
            model: 'gemini-3.5-flash-lite',
          }
        : undefined,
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
