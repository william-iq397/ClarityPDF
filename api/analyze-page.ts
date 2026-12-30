import { GoogleGenAI } from '@google/genai';

export const config = {
  maxDuration: 60,
};

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 5 * 1024 * 1024; // stay safely under Vercel 4.5MB body limit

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

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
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
  setHeader?: (name: string, value: string) => void;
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
        error:
          'GEMINI_API_KEY is missing. Add GEMINI_API_KEY in Vercel Project Settings → Environment Variables, then redeploy.',
      });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const parsedBody = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body ?? {});
    const { imageBase64, mimeType, mode = 'full' } = parsedBody;

    if (typeof imageBase64 !== 'string' || imageBase64.length < 20) {
      res.status(400).json({ error: 'Invalid image payload.' });
      return;
    }
    if (imageBase64.length > MAX_BASE64_LENGTH) {
      res.status(413).json({ error: 'Image is too large. Try using Select area on a smaller section.' });
      return;
    }
    if (typeof mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(mimeType)) {
      res.status(400).json({ error: 'Unsupported image MIME type.' });
      return;
    }

    const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');

    const systemInstruction =
      mode === 'region'
        ? 'OCR this cropped PDF region verbatim (preserve Arabic, English, Arabic-Indic ٠-٩ vs 0-9 digits). Tight box_2d [ymin,xmin,ymax,xmax] 0-1000 covering all characters. Return dir (r/l), font, wt (300-800), it, al (l/c/r), rot degrees, scan, blur (0-1), grain (0-1).'
        : 'Fast OCR for PDF editing. Split labels from values into SEPARATE blocks (e.g. "التاريخ :" separate from "٢٠٢٤/١٢/٨", "No :" separate from "31015382"). Tight box_2d [ymin,xmin,ymax,xmax] 0-1000 hugging ONLY that block characters (zero extra vertical padding). Preserve Arabic & digits verbatim. Fields: dir (r/l), font, wt (300-800), it, al (l/c/r), rot deg. Page: scan, blur (0-1), grain (0-1).';

    const promptText =
      mode === 'region'
        ? 'OCR cropped region to JSON.'
        : 'OCR editable text blocks to JSON.';

    // Use ultra-fast gemini-3.5-flash-lite with zero thinking to complete well inside Vercel timeouts
    const interaction = await withTimeout(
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
      22000,
      'انتهت مهلة المسح. جرّب استخدام تحديد منطقة لقسم أصغر من الصفحة.',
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

    res.status(200).json({
      isScannedOrPhoto: Boolean(parsed.scan),
      estimatedBlur: clamp(Number(parsed.blur) || 0, 0, 1),
      estimatedGrain: clamp(Number(parsed.grain) || 0, 0, 1),
      blocks,
    });
  } catch (err: any) {
    const status = err?.status || err?.statusCode;
    const msg = String(err?.message || '');
    if (msg.toLowerCase().includes('timed out') || msg.includes('مهلة')) {
      res.status(504).json({ error: msg });
      return;
    }
    if (status === 400 || status === 403) {
      res.status(status).json({
        error: 'Detection request was rejected. Please verify your GEMINI_API_KEY in Vercel Environment Variables.',
      });
      return;
    }
    if (status === 429) {
      res.status(429).json({
        error: 'Detection rate limit reached. Please wait a moment and try again.',
      });
      return;
    }
    res.status(500).json({ error: msg || 'Failed to analyze the PDF page.' });
  }
}
