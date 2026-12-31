import 'dotenv/config';
import express from 'express';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import agentEditHandler from './api/agent-edit.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 20 * 1024 * 1024; // ~15 MB image

interface AnalyzeBlockRaw {
  text: string;
  box_2d: [number, number, number, number];
  dir: 'l' | 'r';
  font:
    | 'sans'
    | 'serif'
    | 'mono'
    | 'arabic_naskh'
    | 'arabic_sans'
    | 'arabic_display'
    | 'handwritten';
  wt: number;
  it?: boolean;
  al: 'l' | 'c' | 'r';
  rot?: number;
}

interface AnalyzePageResponse {
  scan: boolean;
  blur: number;
  grain: number;
  blocks: AnalyzeBlockRaw[];
}

const ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    scan: { type: 'boolean' },
    blur: { type: 'number' },
    grain: { type: 'number' },
    blocks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          box_2d: {
            type: 'array',
            items: { type: 'number' },
            minItems: 4,
            maxItems: 4,
          },
          dir: { type: 'string', enum: ['l', 'r'] },
          font: {
            type: 'string',
            enum: [
              'sans',
              'serif',
              'mono',
              'arabic_naskh',
              'arabic_sans',
              'arabic_display',
              'handwritten',
            ],
          },
          wt: { type: 'number' },
          it: { type: 'boolean' },
          al: { type: 'string', enum: ['l', 'c', 'r'] },
          rot: { type: 'number' },
        },
        required: ['text', 'box_2d', 'dir', 'font', 'wt', 'al'],
      },
    },
  },
  required: ['scan', 'blur', 'grain', 'blocks'],
};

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

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const msg = String(err?.message || '').toLowerCase();
      if (msg.includes('timed out') || msg.includes('مهلة') || msg.includes('abort')) {
        throw err;
      }
      const status = err?.status || err?.statusCode || err?.code;
      const isRetryable = status === 429 || status === 502 || status === 503;
      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 450 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/license/public-key', (_req, res) => {
    const publicKeySpkiBase64 = (process.env.LICENSE_PUBLIC_KEY || '').trim();
    const serverSigningEnabled = Boolean((process.env.LICENSE_PRIVATE_KEY || '').trim());
    res.json({
      configured: Boolean(publicKeySpkiBase64),
      serverSigningEnabled,
      publicKeySpkiBase64,
    });
  });

  app.post('/api/admin/license/sign', (req, res) => {
    const privateKeyBase64 = (process.env.LICENSE_PRIVATE_KEY || '').trim();
    if (!privateKeyBase64) {
      res.status(501).json({
        error: 'لم يتم ضبط LICENSE_PRIVATE_KEY على الخادم. يمكنك إنشاء أو استيراد زوج مفاتيح مباشرة داخل صفحة /admin.',
      });
      return;
    }

    const body = req.body ?? {};
    const licensee = typeof body.licensee === 'string' ? body.licensee.trim() : '';
    if (!licensee || licensee.length > 160) {
      res.status(400).json({ error: 'يرجى إدخال اسم الشركة أو العميل بشكل صحيح.' });
      return;
    }

    const licenseId =
      typeof body.licenseId === 'string' && body.licenseId.trim()
        ? body.licenseId.trim().slice(0, 64)
        : `CLP-${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const payload = {
      app: 'ClarityPDF',
      version: 1,
      licenseId,
      licensee,
      contact: typeof body.contact === 'string' ? body.contact.trim().slice(0, 160) : '',
      seatLabel: typeof body.seatLabel === 'string' ? body.seatLabel.trim().slice(0, 120) : '',
      notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '',
      issuedAt: new Date().toISOString(),
      expires: null,
      type: 'perpetual',
    };

    try {
      const pkcs8Der = Buffer.from(privateKeyBase64, 'base64');
      const privateKey = crypto.createPrivateKey({ key: pkcs8Der, format: 'der', type: 'pkcs8' });
      const canonical = JSON.stringify({
        app: payload.app,
        version: payload.version,
        licenseId: payload.licenseId,
        licensee: payload.licensee,
        contact: payload.contact,
        seatLabel: payload.seatLabel,
        notes: payload.notes,
        issuedAt: payload.issuedAt,
        expires: null,
        type: 'perpetual',
      });
      const signature = crypto.sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
      res.json({
        format: 'claritypdf-license-v1',
        algorithm: 'Ed25519',
        payload,
        signature,
      });
    } catch {
      res.status(500).json({ error: 'تعذر التوقيع باستخدام مفتاح الخادم. تأكد من صحة LICENSE_PRIVATE_KEY.' });
    }
  });

  app.post('/api/analyze-page', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error:
            'Visual detection is not configured yet. Please ensure your GEMINI_API_KEY is set in Settings > Secrets.',
        });
        return;
      }

      const {
        imageBase64,
        fullPageImageBase64,
        wholePaperSummary,
        mimeType,
        mode = 'full',
      } = req.body ?? {};

      if (typeof imageBase64 !== 'string' || imageBase64.length < 20) {
        res.status(400).json({ error: 'Invalid image payload.' });
        return;
      }
      if (imageBase64.length > MAX_BASE64_LENGTH) {
        res.status(413).json({ error: 'Image is too large for visual detection.' });
        return;
      }
      if (typeof mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(mimeType)) {
        res.status(400).json({ error: 'Unsupported image MIME type.' });
        return;
      }

      const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
      const hasFullOverview =
        mode === 'region' &&
        typeof fullPageImageBase64 === 'string' &&
        fullPageImageBase64.length > 40 &&
        fullPageImageBase64.length <= MAX_BASE64_LENGTH;
      const cleanOverviewBase64 = hasFullOverview
        ? fullPageImageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '')
        : null;

      const summaryNote =
        wholePaperSummary && typeof wholePaperSummary === 'object'
          ? `\nWhole-paper typography hint: ${JSON.stringify(wholePaperSummary)}`
          : '';

      const systemInstruction =
        mode === 'region'
          ? hasFullOverview
            ? 'You receive TWO images: IMAGE 1 = FULL PAGE OVERVIEW (red dashed box shows target location on the whole paper), IMAGE 2 = ZOOMED CROP of that region. Use IMAGE 1 (the WHOLE PAPER) to judge font family consistently (e.g. arabic_naskh for classic/printed Arabic documents/receipts vs arabic_sans for modern sans), wt (300-800), and true alignment al (l/c/r relative to enclosing table cell, column, or full page center — e.g. centered headers/cell values MUST return "c"). Use IMAGE 2 (ZOOMED CROP) for exact verbatim OCR (Arabic, English, ٠-٩ vs 0-9) and tight box_2d [ymin,xmin,ymax,xmax] 0-1000 relative ONLY to IMAGE 2.'
            : 'OCR this cropped PDF region verbatim (preserve Arabic, English, Arabic-Indic ٠-٩ vs 0-9 digits). Tight box_2d [ymin,xmin,ymax,xmax] 0-1000 covering all characters. Return dir (r/l), font, wt (300-800), it, al (l/c/r), rot degrees, scan, blur (0-1), grain (0-1).'
          : 'Fast OCR for PDF editing from the whole paper perspective. Split labels from values into SEPARATE blocks (e.g. "التاريخ :" separate from "٢٠٢٤/١٢/٨", "No :" separate from "31015382"). Tight box_2d [ymin,xmin,ymax,xmax] 0-1000 hugging ONLY that block characters (zero extra vertical padding). Preserve Arabic & digits verbatim. Judge font family consistently across body text of the whole paper (arabic_naskh vs arabic_sans vs serif vs sans), wt (300-800), it, and true alignment al (l/c/r relative to enclosing table cell/column/page — return "c" whenever centered in a cell or on the page!), rot deg. Page: scan, blur (0-1), grain (0-1).';

      const promptText =
        mode === 'region'
          ? hasFullOverview
            ? `Use IMAGE 1 (full paper) for font/weight/alignment and OCR IMAGE 2 (zoomed crop) to JSON.${summaryNote}`
            : `OCR cropped region to JSON.${summaryNote}`
          : `OCR editable text blocks to JSON.${summaryNote}`;

      const inputParts: any[] = [];
      if (cleanOverviewBase64) {
        inputParts.push({ type: 'text', text: 'IMAGE 1 = FULL PAGE OVERVIEW (use for global paper font family, weight, and alignment):' });
        inputParts.push({
          type: 'image',
          mime_type: 'image/jpeg',
          data: cleanOverviewBase64,
        });
        inputParts.push({ type: 'text', text: 'IMAGE 2 = ZOOMED TARGET REGION (OCR verbatim & return box_2d 0-1000 in THIS crop):' });
      }
      inputParts.push({
        type: 'image',
        mime_type: mimeType,
        data: cleanBase64,
      });
      inputParts.push({
        type: 'text',
        text: promptText,
      });

      let clientDisconnected = false;
      const onClose = () => {
        if (!res.writableEnded) {
          clientDisconnected = true;
        }
      };
      res.on('close', onClose);

      let interaction;
      try {
        interaction = await withRetry(
          () =>
            withTimeout(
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
                  schema: ANALYSIS_SCHEMA,
                },
                store: false,
              }),
              22000,
              'انتهت مهلة المسح. جرّب استخدام تحديد منطقة لقسم أصغر من الصفحة.',
            ),
          1,
        );
      } finally {
        res.off('close', onClose);
      }

      if (clientDisconnected || res.headersSent) {
        return;
      }

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Visual detection returned an empty response. Please try again.' });
        return;
      }

      let parsed: AnalyzePageResponse;
      try {
        parsed = JSON.parse(rawText) as AnalyzePageResponse;
      } catch {
        res.status(502).json({ error: 'Could not parse detection output. Please try again.' });
        return;
      }

      const validCategories = new Set([
        'sans',
        'serif',
        'mono',
        'arabic_naskh',
        'arabic_sans',
        'arabic_display',
        'handwritten',
      ]);

      const blocks = Array.isArray(parsed.blocks)
        ? parsed.blocks
            .filter(
              (b) =>
                b &&
                typeof b.text === 'string' &&
                b.text.trim().length > 0 &&
                Array.isArray(b.box_2d) &&
                b.box_2d.length === 4,
            )
            .map((b) => {
              const [yminRaw, xminRaw, ymaxRaw, xmaxRaw] = b.box_2d.map((n) => Number(n) || 0);
              const ymin = clamp(Math.min(yminRaw, ymaxRaw), 0, 999);
              const ymax = clamp(Math.max(yminRaw, ymaxRaw), ymin + 2, 1000);
              const xmin = clamp(Math.min(xminRaw, xmaxRaw), 0, 999);
              const xmax = clamp(Math.max(xminRaw, xmaxRaw), xmin + 2, 1000);
              const weightNum = Number(b.wt) || 400;
              const snappedWeight = clamp(Math.round(weightNum / 100) * 100, 300, 800);
              return {
                text: b.text,
                box_2d: [ymin, xmin, ymax, xmax] as [number, number, number, number],
                direction: b.dir === 'r' ? 'rtl' : 'ltr',
                fontCategory: validCategories.has(b.font) ? b.font : 'sans',
                fontWeight: snappedWeight,
                italic: Boolean(b.it),
                align: b.al === 'c' ? 'center' : b.al === 'r' ? 'right' : 'left',
                textColor: '#1a1a1a',
                bgColor: '#ffffff',
                rotationDeg: clamp(Number(b.rot) || 0, -45, 45),
                confidence: 0.9,
              };
            })
        : [];

      const rawUsage = (interaction as any)?.usage;
      const inputTokens = Number(rawUsage?.total_input_tokens ?? 0);
      const outputTokens = Number(rawUsage?.total_output_tokens ?? 0);
      const thoughtTokens = Number(rawUsage?.total_thought_tokens ?? 0);
      const cachedTokens = Number(rawUsage?.total_cached_tokens ?? 0);
      const totalTokens = Number(rawUsage?.total_tokens ?? inputTokens + outputTokens + thoughtTokens);

      res.json({
        isScannedOrPhoto: Boolean(parsed.scan),
        estimatedBlur: clamp(Number(parsed.blur) || 0, 0, 1),
        estimatedGrain: clamp(Number(parsed.grain) || 0, 0, 1),
        blocks,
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
      if (res.headersSent) return;
      const status = err?.status || err?.statusCode;
      const msg = String(err?.message || '');
      if (msg.toLowerCase().includes('timed out') || msg.includes('مهلة')) {
        res.status(504).json({ error: msg });
        return;
      }
      if (status === 400 || status === 403) {
        res.status(status).json({
          error: 'تم رفض طلب المسح. يرجى التحقق من مفتاح API في الإعدادات.',
        });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error: 'تم الوصول إلى حد الاستخدام المؤقت. يرجى المحاولة بعد قليل.',
        });
        return;
      }
      res.status(500).json({
        error: msg || 'فشل تحليل صفحة PDF.',
      });
    }
  });

  app.post('/api/agent-edit', async (req, res) => {
    await agentEditHandler(req, res);
  });

  if (isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ClarityPDF server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
