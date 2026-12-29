import 'dotenv/config';
import express from 'express';
import path from 'path';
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

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const status = err?.status || err?.statusCode || err?.code;
      const isRetryable = status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      if (!isRetryable || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 600 * Math.pow(2, attempt);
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

  app.post('/api/analyze-page', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error:
            'Visual detection is not configured yet. Please ensure your GEMINI_API_KEY is set in Settings > Secrets.',
        });
        return;
      }

      const { imageBase64, mimeType, mode = 'full' } = req.body ?? {};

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

      const systemInstruction =
        mode === 'region'
          ? 'Extract verbatim visible text (preserve Arabic, English, Arabic-Indic ٠-٩ vs 0-9 digits strictly) inside this cropped PDF region. Include EVERY visible digit/letter on both ends in box_2d [ymin,xmin,ymax,xmax] 0-1000. Return dir (r=rtl, l=ltr), font, wt (300-800), it (italic), al (l/c/r), rot (line tilt angle in degrees if sloped), scan (bool), blur (0-1), grain (0-1).'
          : 'Precision OCR for PDF editing. Extract each distinct editable value, date, number, label, or line. CRITICAL: Split labels from values into SEPARATE blocks (e.g. "التاريخ :" separate from "٢٠٢٤/١٢/٨", "No :" separate from "31015382"). Make box_2d [ymin,xmin,ymax,xmax] 0-1000 tightly hug ONLY the characters of that block (include every digit/letter inside that line, zero extra vertical padding into neighboring lines). Preserve Arabic & digits verbatim. Fields: dir (r=rtl, l=ltr), font (sans/serif/mono/arabic_naskh/arabic_sans/arabic_display/handwritten), wt (300-800), it (bool), al (l/c/r), rot (skew degrees if tilted). Page flags: scan (bool), blur (0-1), grain (0-1).';

      const promptText =
        mode === 'region'
          ? 'OCR this cropped region into JSON.'
          : 'OCR all editable text blocks on this page into JSON.';

      const interaction = await withRetry(() =>
        ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          system_instruction: systemInstruction,
          input: [
            {
              type: 'image',
              mime_type: mimeType,
              data: cleanBase64,
            },
            {
              type: 'text',
              text: promptText,
            },
          ],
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
      );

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

      res.json({
        isScannedOrPhoto: Boolean(parsed.scan),
        estimatedBlur: clamp(Number(parsed.blur) || 0, 0, 1),
        estimatedGrain: clamp(Number(parsed.grain) || 0, 0, 1),
        blocks,
      });
    } catch (err: any) {
      const status = err?.status || err?.statusCode;
      if (status === 400 || status === 403) {
        res.status(status).json({
          error:
            'Detection request was rejected. Please verify your API key in Settings > Secrets.',
        });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error:
            'Detection rate limit reached. Please wait a moment and try again, or check your quota in Settings > Secrets.',
        });
        return;
      }
      res.status(500).json({
        error: err?.message || 'Failed to analyze the PDF page.',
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
