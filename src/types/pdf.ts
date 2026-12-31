export type FontCategory =
  | 'sans'
  | 'serif'
  | 'mono'
  | 'arabic_naskh'
  | 'arabic_sans'
  | 'arabic_display'
  | 'handwritten';

export type TextDirection = 'ltr' | 'rtl';
export type TextAlign = 'left' | 'center' | 'right';
export type BlockSource = 'native' | 'ai' | 'manual';
export type EngineMode = 'ai' | 'local';

export interface TextStyle {
  fontFamily: string;
  fontCategory: FontCategory;
  fontSizePt: number; // In PDF points relative to page heightPt
  fontWeight: number; // 300..800
  italic: boolean;
  color: string; // Hex ink color sampled from document
  align: TextAlign;
  direction: TextDirection;
  letterSpacingPt: number;
  lineHeight: number;
  rotationDeg: number; // Skew angle for tilted scans/photos
  opacity: number; // 0.3..1
  blurPx: number; // Optical softness match for scanned/photo PDFs
  grainStrength: number; // 0..1 paper texture blend
}

export interface BoundingBoxNorm {
  x: number; // 0..1 from left
  y: number; // 0..1 from top
  w: number; // 0..1 width
  h: number; // 0..1 height
}

export interface EraseMarginsPt {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface TextBlock {
  id: string;
  pageIndex: number; // 0-based
  source: BlockSource;
  originalText: string;
  text: string;
  box: BoundingBoxNorm;
  originalBox?: BoundingBoxNorm;
  // Optional pixel offset nudges in PDF points (user fine-tuning)
  offsetXPt: number;
  offsetYPt: number;
  // Whether this block should erase the pixels underneath it (true for edited existing text, false for newly added freeform text)
  eraseBackground: boolean;
  // Explicit user-controlled cut margins outside the selected box (in PDF points, default 0 on all sides)
  erasePad?: EraseMarginsPt;
  // True once user manually rotated the block (so 0° is respected even if OCR detected skew)
  userRotated?: boolean;
  // Background hint from detection/sampling
  bgColorHint: string;
  style: TextStyle;
  originalStyle: TextStyle;
  confidence: number;
  // True if user explicitly tweaked style or text
  isCustomFit: boolean;
  // Preserve horizontal rule line detected directly under the text
  hasUnderline?: boolean;
  // Allow shrinking slightly to fit narrow original slot if text gets longer
  fitMode: 'auto' | 'keep-size';
}

export interface BrushStroke {
  id: string;
  color: string; // Hex color
  thicknessPx: number; // 2..20 in page CSS pixels at 100% zoom (1.333 px per PDF pt)
  points: Array<{ x: number; y: number }>; // Normalized 0..1 page coordinates
  layer: 'below' | 'above'; // Below or above edited text patches
  blockId?: string | null; // Optionally tied to the selected block when painted
}

export interface PageState {
  pageIndex: number;
  widthPt: number;
  heightPt: number;
  rotationDeg: number;
  // High-resolution base render data URL/canvas cache key
  renderWidth: number;
  renderHeight: number;
  blocks: TextBlock[];
  brushStrokes?: BrushStroke[];
  nativeExtracted: boolean;
  aiAnalyzed: boolean;
  isScannedOrPhoto: boolean;
  estimatedBlur: number;
  estimatedGrain: number;
  thumbnailUrl: string;
}

export interface FontOption {
  id: string;
  label: string;
  cssFamily: string;
  script: 'latin' | 'arabic' | 'both';
  category: FontCategory;
}
