import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  ScanLine,
  Check,
  Sparkles,
  RotateCw,
  Maximize2,
  Wand2,
} from 'lucide-react';
import {
  FULL_IMAGE_QUAD,
  detectDocumentCorners,
  enhanceAsCleanScan,
  rotateCanvas90CW,
  type DocumentQuad,
  type PointNorm,
  type ScanEnhanceMode,
} from '../lib/documentScanner';

interface ScanEnhanceModalProps {
  sourceCanvas: HTMLCanvasElement;
  fileName: string;
  reasons: string[];
  isApplying: boolean;
  onConfirmEnhanced: (
    mode: ScanEnhanceMode,
    corners: DocumentQuad,
    workingCanvas: HTMLCanvasElement,
  ) => void;
  onKeepOriginal: () => void;
  onCancel: () => void;
}

const MODE_OPTIONS: Array<{
  id: ScanEnhanceMode;
  label: string;
  hint: string;
  accent?: boolean;
}> = [
  {
    id: 'color-original',
    label: 'ملوّن أصلي',
    hint: 'يحفظ لون الورقة الأصلي والأختام والتواقيع مع إزالة الظلال وقص الحواف',
    accent: true,
  },
  {
    id: 'color-white',
    label: 'ورق أبيض ملوّن',
    hint: 'يجعل الخلفية بيضاء صافية مع الحفاظ على ألوان الأختام والتواقيع بوضوح',
  },
  {
    id: 'bw',
    label: 'أبيض وأسود حاد',
    hint: 'نسخة طباعة حادة مناسبة للنصوص والفواتير والمستندات الرسمية',
  },
];

export const ScanEnhanceModal: React.FC<ScanEnhanceModalProps> = ({
  sourceCanvas,
  fileName,
  reasons,
  isApplying,
  onConfirmEnhanced,
  onKeepOriginal,
  onCancel,
}) => {
  const [workingCanvas, setWorkingCanvas] = useState<HTMLCanvasElement>(sourceCanvas);
  const [mode, setMode] = useState<ScanEnhanceMode>('color-original');
  const [mobileTab, setMobileTab] = useState<'after' | 'before'>('after');
  const [corners, setCorners] = useState<DocumentQuad>(() => detectDocumentCorners(sourceCanvas).corners);
  const [foundQuad, setFoundQuad] = useState<boolean>(() => detectDocumentCorners(sourceCanvas).foundQuad);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const [loupeClientPos, setLoupeClientPos] = useState<{ x: number; y: number } | null>(null);

  const cropStageRef = useRef<HTMLDivElement>(null);
  const cropContainerRef = useRef<HTMLDivElement>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const [containerSize, setContainerSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    setWorkingCanvas(sourceCanvas);
    const detected = detectDocumentCorners(sourceCanvas);
    setCorners(detected.corners);
    setFoundQuad(detected.foundQuad);
  }, [sourceCanvas]);

  // Measure the available crop pane so the interactive image always fits 100% cleanly on every screen size
  useEffect(() => {
    const el = cropContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setContainerSize({ w: Math.max(0, rect.width), h: Math.max(0, rect.height) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [mobileTab]);

  // Allow Escape key to dismiss modal cleanly when idle
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isApplying) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isApplying, onCancel]);

  const fittedStageStyle = useMemo<React.CSSProperties>(() => {
    const padX = 48; // room for 44px touch handles at extreme left/right corners
    const padY = 48;
    const availW = containerSize.w - padX;
    const availH = containerSize.h - padY;
    const imgW = Math.max(1, workingCanvas.width);
    const imgH = Math.max(1, workingCanvas.height);

    if (availW > 40 && availH > 40) {
      const scale = Math.min(availW / imgW, availH / imgH);
      return {
        width: `${Math.max(40, Math.round(imgW * scale))}px`,
        height: `${Math.max(40, Math.round(imgH * scale))}px`,
      };
    }
    return {
      width: '100%',
      maxWidth: '320px',
      aspectRatio: `${imgW} / ${imgH}`,
    };
  }, [containerSize.h, containerSize.w, workingCanvas.height, workingCanvas.width]);

  const originalPreviewUrl = useMemo(() => {
    const maxSide = 720;
    const longSide = Math.max(workingCanvas.width, workingCanvas.height, 1);
    const scale = longSide > maxSide ? maxSide / longSide : 1;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(workingCanvas.width * scale));
    c.height = Math.max(1, Math.round(workingCanvas.height * scale));
    const ctx = c.getContext('2d', { alpha: false })!;
    ctx.drawImage(workingCanvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  }, [workingCanvas]);

  const [enhancedPreviewUrl, setEnhancedPreviewUrl] = useState<string>('');
  const [isRenderingPreview, setIsRenderingPreview] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setIsRenderingPreview(true);
    // Debounce slightly while dragging a corner so UI stays silky smooth
    const delay = draggingIdx !== null ? 90 : 20;
    const id = window.setTimeout(() => {
      if (cancelled) return;
      const preview = enhanceAsCleanScan(workingCanvas, mode, corners, 760);
      if (!cancelled) {
        setEnhancedPreviewUrl(preview.toDataURL('image/jpeg', 0.9));
        setIsRenderingPreview(false);
      }
    }, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [workingCanvas, mode, corners, draggingIdx]);

  const handleRotate90 = () => {
    const rotated = rotateCanvas90CW(workingCanvas);
    setWorkingCanvas(rotated);
    const detected = detectDocumentCorners(rotated);
    setCorners(detected.corners);
    setFoundQuad(detected.foundQuad);
  };

  const handleAutoDetect = () => {
    const detected = detectDocumentCorners(workingCanvas);
    setCorners(detected.corners);
    setFoundQuad(detected.foundQuad);
  };

  const handleResetFull = () => {
    setCorners([
      { ...FULL_IMAGE_QUAD[0] },
      { ...FULL_IMAGE_QUAD[1] },
      { ...FULL_IMAGE_QUAD[2] },
      { ...FULL_IMAGE_QUAD[3] },
    ]);
    setFoundQuad(false);
  };

  const updateCornerFromPointer = (idx: number, clientX: number, clientY: number) => {
    const stage = cropStageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    setLoupeClientPos({
      x: rect.left + nx * rect.width,
      y: rect.top + ny * rect.height,
    });
    setCorners((prev) => {
      const next = prev.map((p) => ({ ...p })) as DocumentQuad;
      next[idx] = { x: nx, y: ny };
      return next;
    });
  };

  // Render crisp 2x Retina magnifying loupe centered on the exact corner being placed
  useEffect(() => {
    if (draggingIdx === null) return;
    const loupe = loupeCanvasRef.current;
    if (!loupe) return;
    const ctx = loupe.getContext('2d');
    if (!ctx) return;

    const size = loupe.width; // 192px backing for 96px CSS display
    const half = size / 2;
    const pt = corners[draggingIdx];
    const iw = workingCanvas.width;
    const ih = workingCanvas.height;

    const srcSpan = Math.max(80, Math.min(iw, ih) * 0.14);
    const scale = size / srcSpan;
    const cx = pt.x * iw;
    const cy = pt.y * ih;

    ctx.save();
    ctx.clearRect(0, 0, size, size);

    // Clip to crisp circular lens
    ctx.beginPath();
    ctx.arc(half, half, half, 0, Math.PI * 2);
    ctx.clip();

    // Clean backdrop outside image bounds when dragging near corners/edges
    ctx.fillStyle = '#dde2ea';
    ctx.fillRect(0, 0, size, size);

    // Draw zoomed slice directly from high-resolution workingCanvas
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      workingCanvas,
      cx - srcSpan / 2,
      cy - srcSpan / 2,
      srcSpan,
      srcSpan,
      0,
      0,
      size,
      size,
    );

    // Draw the two adjacent perspective edge lines converging right at the loupe center
    const prevPt = corners[(draggingIdx + 3) % 4];
    const nextPt = corners[(draggingIdx + 1) % 4];
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(half + (prevPt.x * iw - cx) * scale, half + (prevPt.y * ih - cy) * scale);
    ctx.lineTo(half, half);
    ctx.lineTo(half + (nextPt.x * iw - cx) * scale, half + (nextPt.y * ih - cy) * scale);
    ctx.stroke();

    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(half + (prevPt.x * iw - cx) * scale, half + (prevPt.y * ih - cy) * scale);
    ctx.lineTo(half, half);
    ctx.lineTo(half + (nextPt.x * iw - cx) * scale, half + (nextPt.y * ih - cy) * scale);
    ctx.stroke();

    // Precision crosshair centered on exact selected pixel
    const arm = 18;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(half - arm, half);
    ctx.lineTo(half + arm, half);
    ctx.moveTo(half, half - arm);
    ctx.lineTo(half, half + arm);
    ctx.stroke();

    ctx.strokeStyle = '#1d4ed8';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(half - arm, half);
    ctx.lineTo(half + arm, half);
    ctx.moveTo(half, half - arm);
    ctx.lineTo(half, half + arm);
    ctx.stroke();

    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.arc(half, half, 3.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }, [corners, draggingIdx, workingCanvas]);

  const loupeScreenStyle = useMemo<React.CSSProperties | null>(() => {
    if (draggingIdx === null || !loupeClientPos || typeof window === 'undefined') return null;
    const loupeSize = 96;
    const half = loupeSize / 2;
    const offset = 84;
    let cy = loupeClientPos.y - offset;
    if (cy - half < 12) {
      cy = loupeClientPos.y + offset;
    }
    const cx = Math.max(half + 10, Math.min(window.innerWidth - half - 10, loupeClientPos.x));
    const clampedY = Math.max(half + 10, Math.min(window.innerHeight - half - 10, cy));
    return {
      left: `${cx}px`,
      top: `${clampedY}px`,
      width: `${loupeSize}px`,
      height: `${loupeSize}px`,
    };
  }, [draggingIdx, loupeClientPos]);

  const polygonPoints = corners.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');
  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  const isCropped = corners.some(
    (p: PointNorm, i: number) => Math.abs(p.x - FULL_IMAGE_QUAD[i].x) > 0.015 || Math.abs(p.y - FULL_IMAGE_QUAD[i].y) > 0.015,
  );

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-2 pt-[max(8px,env(safe-area-inset-top))] pb-[max(8px,env(safe-area-inset-bottom))] sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="scan-enhance-title"
    >
      <div className="w-full max-w-[960px] max-h-[calc(100dvh-16px)] sm:max-h-[92dvh] bg-white rounded-xl sm:rounded-2xl border border-[#e2e5ea] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-3.5 sm:px-5 py-2.5 sm:py-3 border-b border-[#e5e7eb] flex items-start justify-between gap-2.5 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg bg-[#eef2ff] text-[#2563eb] flex items-center justify-center shrink-0">
                <ScanLine className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
              <h2 id="scan-enhance-title" className="text-[13px] sm:text-base font-bold text-[#111827] leading-snug">
                تحويل الصورة إلى نسخة سكانر مستقيمة
              </h2>
            </div>
            <p className="mt-0.5 sm:mt-1 text-[10.5px] sm:text-xs text-[#6b7280] leading-relaxed line-clamp-2 sm:line-clamp-none">
              <span dir="auto" className="font-medium text-[#374151]">{fileName}</span>
              {reasons.length > 0 ? ` · ${reasons.slice(0, 2).join(' · ')}` : ''}
              {foundQuad ? ' · تم تحديد حدود الورقة تلقائياً، يمكنك سحب الزوايا لتعديلها.' : ' · يمكنك سحب الزوايا الزرقاء لقص الورقة وتعديل ميلها.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isApplying}
            aria-label="إغلاق"
            className="p-1.5 rounded-lg text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6] disabled:opacity-40 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Toggle + Controls */}
        <div className="px-3 sm:px-5 py-2 bg-[#fafbfc] border-b border-[#eef0f4] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 shrink-0">
          <div className="grid grid-cols-3 sm:flex items-center gap-1 bg-[#eef0f3] p-1 rounded-lg w-full sm:w-auto">
            {MODE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={isApplying}
                onClick={() => setMode(opt.id)}
                className={`h-8 sm:h-7 px-1.5 sm:px-3 rounded-md text-[10.5px] sm:text-xs font-medium transition-colors flex items-center justify-center gap-1 whitespace-nowrap ${
                  mode === opt.id
                    ? 'bg-white text-[#111827] shadow-sm'
                    : 'text-[#6b7280] hover:text-[#111827]'
                }`}
              >
                {opt.accent && <Sparkles className="w-3 h-3 text-[#2563eb] shrink-0 hidden sm:inline" />}
                <span className="truncate">{opt.label}</span>
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-1.5 w-full sm:w-auto">
            <div className="flex items-center gap-1.5 flex-1 sm:flex-none">
              <button
                type="button"
                onClick={handleAutoDetect}
                disabled={isApplying}
                title="إعادة اكتشاف حدود الورقة تلقائياً"
                className="flex-1 sm:flex-none h-8 sm:h-7 px-2.5 rounded-md border border-[#d1d5db] bg-white text-[11px] font-medium text-[#374151] hover:bg-[#f3f4f6] flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <Wand2 className="w-3 h-3 shrink-0" />
                تلقائي
              </button>
              <button
                type="button"
                onClick={handleResetFull}
                disabled={isApplying || !isCropped}
                title="استخدام كامل الصورة دون قص"
                className="flex-1 sm:flex-none h-8 sm:h-7 px-2.5 rounded-md border border-[#d1d5db] bg-white text-[11px] font-medium text-[#374151] hover:bg-[#f3f4f6] disabled:opacity-40 flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <Maximize2 className="w-3 h-3 shrink-0" />
                كامل
              </button>
              <button
                type="button"
                onClick={handleRotate90}
                disabled={isApplying}
                title="تدوير الصورة 90°"
                className="flex-1 sm:flex-none h-8 sm:h-7 px-2 rounded-md border border-[#d1d5db] bg-white text-[11px] font-medium text-[#374151] hover:bg-[#f3f4f6] flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <RotateCw className="w-3 h-3 shrink-0" />
                تدوير
              </button>
            </div>
          </div>
        </div>

        {/* Mode hint + mobile tab switcher */}
        <div className="px-3 sm:px-5 py-1.5 bg-white border-b border-[#f1f3f6] flex items-center justify-between gap-2 shrink-0">
          <span className="text-[10.5px] sm:text-[11px] text-[#6b7280] leading-snug line-clamp-1">
            {activeModeMeta.hint}
          </span>
          <div className="flex sm:hidden items-center gap-1 bg-[#eef0f3] p-0.5 rounded-md shrink-0">
            <button
              type="button"
              onClick={() => setMobileTab('after')}
              className={`h-7 px-2.5 rounded text-[11px] font-medium whitespace-nowrap ${
                mobileTab === 'after' ? 'bg-white text-[#2563eb] shadow-sm' : 'text-[#6b7280]'
              }`}
            >
              بعد المسح
            </button>
            <button
              type="button"
              onClick={() => setMobileTab('before')}
              className={`h-7 px-2.5 rounded text-[11px] font-medium whitespace-nowrap ${
                mobileTab === 'before' ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280]'
              }`}
            >
              ضبط الحواف
            </button>
          </div>
        </div>

        {/* Side-by-side Interactive Crop + Flatbed Scan Result */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2.5 sm:p-4 bg-[#f4f5f7] flex flex-col">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 sm:gap-4 flex-1 min-h-0">
            {/* Original with draggable 4-corner handles */}
            <div
              className={`${mobileTab === 'after' ? 'hidden sm:flex' : 'flex'} flex-col rounded-xl overflow-hidden border border-[#dce1e8] bg-white min-h-0`}
            >
              <div className="px-3 py-1.5 bg-[#f9fafb] border-b border-[#e5e7eb] text-[11px] font-semibold text-[#4b5563] flex items-center justify-between shrink-0">
                <span className="truncate">الأصل — اسحب الزوايا الأربع للقص</span>
                {isCropped && (
                  <span className="text-[10px] font-normal text-[#2563eb] shrink-0 mr-2">مقصوص</span>
                )}
              </div>
              <div
                ref={cropContainerRef}
                className="flex-1 min-h-[210px] sm:min-h-[250px] lg:min-h-[340px] max-h-[60dvh] sm:max-h-[56dvh] flex items-center justify-center p-6 bg-[#eceff3] overflow-hidden"
              >
                <div
                  ref={cropStageRef}
                  className="relative select-none touch-none shadow-md shrink-0"
                  style={fittedStageStyle}
                >
                  <img
                    src={originalPreviewUrl}
                    alt="الصورة الأصلية"
                    draggable={false}
                    className="w-full h-full block rounded-sm pointer-events-none"
                  />

                  {/* Dimmed outer mask + crisp blue perspective polygon */}
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    <defs>
                      <mask id="clarity-crop-mask">
                        <rect x="0" y="0" width="100" height="100" fill="white" />
                        <polygon points={polygonPoints} fill="black" />
                      </mask>
                    </defs>
                    <rect
                      x="0"
                      y="0"
                      width="100"
                      height="100"
                      fill="rgba(15,23,42,0.42)"
                      mask="url(#clarity-crop-mask)"
                    />
                    <polygon
                      points={polygonPoints}
                      fill="none"
                      stroke="#2563eb"
                      strokeWidth="1.5"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>

                  {/* 4 Draggable corner handles (44px touch target on mobile, crisp visible ring) */}
                  {corners.map((pt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      aria-label={`زاوية ${idx + 1}`}
                      style={{
                        left: `${pt.x * 100}%`,
                        top: `${pt.y * 100}%`,
                      }}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                        setDraggingIdx(idx);
                        updateCornerFromPointer(idx, e.clientX, e.clientY);
                      }}
                      onPointerMove={(e) => {
                        if (draggingIdx !== idx) return;
                        e.preventDefault();
                        updateCornerFromPointer(idx, e.clientX, e.clientY);
                      }}
                      onPointerUp={(e) => {
                        if (draggingIdx === idx) {
                          setDraggingIdx(null);
                          setLoupeClientPos(null);
                          if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) {
                            (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
                          }
                        }
                      }}
                      onPointerCancel={() => {
                        setDraggingIdx(null);
                        setLoupeClientPos(null);
                      }}
                      className={`absolute -translate-x-1/2 -translate-y-1/2 w-11 h-11 sm:w-8 sm:h-8 rounded-full flex items-center justify-center cursor-grab active:cursor-grabbing touch-none transition-transform ${
                        draggingIdx === idx ? 'scale-115 z-20' : 'z-10'
                      }`}
                    >
                      <span className="w-4 h-4 sm:w-3.5 sm:h-3.5 rounded-full bg-white border-[2.5px] border-[#2563eb] shadow-md block" />
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Enhanced Flatbed Scan Output */}
            <div
              className={`${mobileTab === 'before' ? 'hidden sm:flex' : 'flex'} flex-col rounded-xl overflow-hidden border-2 border-[#2563eb] bg-white min-h-0`}
            >
              <div className="px-3 py-1.5 bg-[#eef2ff] border-b border-[#dbeafe] text-[11px] font-semibold text-[#1d4ed8] flex items-center justify-between shrink-0">
                <span className="truncate">بعد المسح الضوئي ({activeModeMeta.label})</span>
                <Check className="w-3.5 h-3.5 shrink-0" />
              </div>
              <div className="flex-1 min-h-[210px] sm:min-h-[250px] lg:min-h-[340px] max-h-[60dvh] sm:max-h-[56dvh] flex items-center justify-center p-4 sm:p-5 bg-[#f8faff] relative overflow-hidden">
                {enhancedPreviewUrl ? (
                  <img
                    src={enhancedPreviewUrl}
                    alt="الصورة بعد المسح الضوئي"
                    className={`max-w-full max-h-full object-contain rounded-sm shadow-md transition-opacity ${
                      isRenderingPreview ? 'opacity-65' : 'opacity-100'
                    }`}
                  />
                ) : (
                  <div className="flex flex-col items-center gap-2 text-xs text-[#6b7280]">
                    <div className="w-5 h-5 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin" />
                    <span>جارٍ تطبيق المسح…</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-3 sm:px-5 py-2.5 sm:py-3 pb-[max(10px,env(safe-area-inset-bottom))] border-t border-[#e5e7eb] bg-white flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onKeepOriginal}
            disabled={isApplying}
            className="h-10 sm:h-9 px-4 rounded-lg border border-[#d1d5db] bg-white text-xs font-medium text-[#374151] hover:bg-[#f9fafb] disabled:opacity-50 transition-colors"
          >
            إبقاء الصورة الأصلية
          </button>
          <button
            type="button"
            onClick={() => onConfirmEnhanced(mode, corners, workingCanvas)}
            disabled={isApplying}
            className="h-10 sm:h-9 px-4 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] disabled:opacity-60 flex items-center justify-center gap-2 transition-colors"
          >
            {isApplying ? (
              <>
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                <span>جارٍ التحويل إلى PDF…</span>
              </>
            ) : (
              <>
                <ScanLine className="w-3.5 h-3.5" />
                <span>استخدام النسخة المحسّنة</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Magnifying Loupe while dragging any corner handle (never occluded by finger or container) */}
      {draggingIdx !== null && loupeScreenStyle && (
        <div
          aria-hidden="true"
          style={loupeScreenStyle}
          className="fixed z-[60] -translate-x-1/2 -translate-y-1/2 rounded-full pointer-events-none shadow-[0_12px_28px_-4px_rgba(15,23,42,0.42)] ring-[3px] ring-white outline outline-2 outline-[#2563eb] overflow-hidden bg-[#dde2ea]"
        >
          <canvas
            ref={loupeCanvasRef}
            width={192}
            height={192}
            className="w-full h-full block"
          />
        </div>
      )}
    </div>
  );
};
