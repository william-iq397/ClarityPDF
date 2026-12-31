import React, { useMemo, useState } from 'react';
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  RotateCcw,
  Trash2,
  Pipette,
  ChevronDown,
  ChevronUp,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Search,
  Italic,
  PanelRightClose,
  Paintbrush,
  Undo2,
} from 'lucide-react';
import type { TextAlign, TextBlock, TextDirection } from '../types/pdf';
import { FONT_OPTIONS, detectDirection } from '../lib/fonts';
import { isBlockModified } from '../lib/pdfEngine';

interface InspectorPanelProps {
  blocks: TextBlock[];
  selectedBlock: TextBlock | null;
  hoveredBlockId?: string | null;
  onSelectBlock: (id: string | null) => void;
  onHoverBlock?: (id: string | null) => void;
  onUpdateBlock: (id: string, updater: (b: TextBlock) => TextBlock, recordHistory?: boolean) => void;
  onResetBlock: (id: string) => void;
  onDeleteBlock: (id: string) => void;
  eyedropperActive: boolean;
  onToggleEyedropper: () => void;
  brushActive: boolean;
  brushColor: string;
  brushThickness: number;
  brushLayer: 'below' | 'above';
  brushStrokeCount: number;
  brushEyedropperActive: boolean;
  onToggleBrush: () => void;
  onChangeBrushColor: (hex: string) => void;
  onChangeBrushThickness: (px: number) => void;
  onChangeBrushLayer: (layer: 'below' | 'above') => void;
  onToggleBrushEyedropper: () => void;
  onUndoBrushStroke: () => void;
  onClearBrushStrokes: () => void;
  onRunDeepDetect: () => void;
  onCancelScan?: () => void;
  isAnalyzing: boolean;
  onCollapse?: () => void;
  onCutMarginHoverChange?: (active: boolean) => void;
}

const WEIGHT_OPTIONS = [
  { value: 300, label: 'خفيف' },
  { value: 400, label: 'عادي' },
  { value: 500, label: 'متوسط' },
  { value: 600, label: 'شبه عريض' },
  { value: 700, label: 'عريض' },
  { value: 800, label: 'عريض جداً' },
];

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  blocks,
  selectedBlock,
  hoveredBlockId,
  onSelectBlock,
  onHoverBlock,
  onUpdateBlock,
  onResetBlock,
  onDeleteBlock,
  eyedropperActive,
  onToggleEyedropper,
  brushActive,
  brushColor,
  brushThickness,
  brushLayer,
  brushStrokeCount,
  brushEyedropperActive,
  onToggleBrush,
  onChangeBrushColor,
  onChangeBrushThickness,
  onChangeBrushLayer,
  onToggleBrushEyedropper,
  onUndoBrushStroke,
  onClearBrushStrokes,
  onRunDeepDetect,
  onCancelScan,
  isAnalyzing,
  onCollapse,
  onCutMarginHoverChange,
}) => {
  const [listFilter, setListFilter] = useState<'all' | 'edited'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showFineMatch, setShowFineMatch] = useState(false);
  const textDirtyRef = React.useRef(false);

  const editedCount = useMemo(() => blocks.filter(isBlockModified).length, [blocks]);

  const filteredBlocks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return blocks.filter((b) => {
      if (listFilter === 'edited' && !isBlockModified(b)) return false;
      if (!q) return true;
      return b.text.toLowerCase().includes(q) || b.originalText.toLowerCase().includes(q);
    });
  }, [blocks, listFilter, searchQuery]);

  if (selectedBlock) {
    const modified = isBlockModified(selectedBlock);
    const latinFonts = FONT_OPTIONS.filter((f) => f.script === 'latin' || f.script === 'both');
    const arabicFonts = FONT_OPTIONS.filter((f) => f.script === 'arabic' || f.script === 'both');

    return (
      <aside
        dir="rtl"
        className="w-[min(340px,92vw)] lg:w-[300px] shrink-0 border-l border-[#e2e5ea] bg-white flex flex-col h-full overflow-hidden shadow-2xl lg:shadow-none"
      >
        <div className="h-11 px-4 border-b border-[#e2e5ea] flex items-center justify-between gap-2 shrink-0">
          <button
            onClick={() => onSelectBlock(null)}
            className="text-xs font-medium text-[#4b5563] hover:text-[#111827] flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            كل النصوص
          </button>

          <div className="flex items-center gap-1 shrink-0">
            {modified && selectedBlock.source !== 'manual' && (
              <button
                onClick={() => onResetBlock(selectedBlock.id)}
                title="استعادة النص والتنسيق الأصلي"
                className="p-1.5 rounded-md text-[#4b5563] hover:text-[#111827] hover:bg-[#f3f4f6] transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
            {selectedBlock.source === 'manual' && (
              <button
                onClick={() => onDeleteBlock(selectedBlock.id)}
                title="حذف النص المضاف"
                className="p-1.5 rounded-md text-red-600 hover:bg-red-50 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            {onCollapse && (
              <button
                onClick={onCollapse}
                title="إخفاء المحرر اليدوي"
                className="p-1.5 rounded-md text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6] transition-colors"
              >
                <PanelRightClose className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overflow-x-hidden px-3.5 py-4 pb-[max(24px,env(safe-area-inset-bottom))] space-y-5 min-w-0">
          {/* Content Editor */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="block-text-input"
                className="text-xs font-semibold text-[#111827]"
              >
                محتوى النص
              </label>
              <span className="text-[11px] text-[#6b7280]">
                {selectedBlock.style.direction === 'rtl' ? 'من اليمين' : 'من اليسار'}
              </span>
            </div>
            <textarea
              id="block-text-input"
              dir="auto"
              rows={Math.min(5, Math.max(2, selectedBlock.text.split('\n').length + 1))}
              value={selectedBlock.text}
              onChange={(e) => {
                const nextText = e.target.value;
                textDirtyRef.current = true;
                onUpdateBlock(
                  selectedBlock.id,
                  (b) => {
                    const autoDir = detectDirection(nextText);
                    return {
                      ...b,
                      text: nextText,
                      style: {
                        ...b.style,
                        direction: b.isCustomFit ? b.style.direction : autoDir,
                      },
                    };
                  },
                  false,
                );
              }}
              onBlur={() => {
                if (textDirtyRef.current) {
                  textDirtyRef.current = false;
                  onUpdateBlock(selectedBlock.id, (b) => b, true);
                }
              }}
              placeholder="اكتب النص البديل…"
              className="w-full rounded-lg border border-[#d1d5db] bg-[#f9fafb] px-3 py-2 text-base sm:text-sm text-[#111827] leading-relaxed focus:bg-white focus:border-[#2563eb] focus:outline-none focus:ring-2 focus:ring-[#2563eb]/15 resize-y"
            />
            {selectedBlock.originalText && selectedBlock.text !== selectedBlock.originalText && (
              <p className="mt-1.5 text-[11px] text-[#6b7280] truncate" dir="auto" title={selectedBlock.originalText}>
                الأصل: {selectedBlock.originalText}
              </p>
            )}
          </div>

          <div className="border-t border-[#eceff3] pt-4 space-y-3.5">
            <div className="text-xs font-semibold text-[#111827]">مطابقة الخط والتنسيق</div>

            {/* Font Family */}
            <div>
              <label htmlFor="font-family-select" className="block text-[11px] text-[#6b7280] mb-1">
                نوع الخط
              </label>
              <select
                id="font-family-select"
                value={selectedBlock.style.fontFamily}
                onChange={(e) =>
                  onUpdateBlock(
                    selectedBlock.id,
                    (b) => ({ ...b, style: { ...b.style, fontFamily: e.target.value } }),
                    true,
                  )
                }
                className="w-full h-9 rounded-lg border border-[#d1d5db] bg-white px-2.5 text-xs text-[#111827] focus:border-[#2563eb] focus:outline-none"
              >
                <optgroup label="خطوط عربية">
                  {arabicFonts.map((f) => (
                    <option key={`ar-${f.id}`} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="خطوط إنجليزية ولاتينية">
                  {latinFonts.map((f) => (
                    <option key={`la-${f.id}`} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>

            {/* Size + Weight */}
            <div className="grid grid-cols-2 gap-2">
              <div className="min-w-0">
                <label htmlFor="font-size-input" className="block text-[11px] text-[#6b7280] mb-1 truncate">
                  الحجم (نقطة)
                </label>
                <input
                  id="font-size-input"
                  type="number"
                  min={5}
                  max={120}
                  step={0.5}
                  value={selectedBlock.style.fontSizePt}
                  onChange={(e) => {
                    const val = Math.max(5, Math.min(120, Number(e.target.value) || 10));
                    onUpdateBlock(
                      selectedBlock.id,
                      (b) => ({ ...b, style: { ...b.style, fontSizePt: val } }),
                      true,
                    );
                  }}
                  className="w-full min-w-0 h-9 rounded-lg border border-[#d1d5db] bg-white px-2 text-xs font-mono-tabular text-[#111827] focus:border-[#2563eb] focus:outline-none"
                />
              </div>

              <div className="min-w-0">
                <label htmlFor="font-weight-select" className="block text-[11px] text-[#6b7280] mb-1 truncate">
                  السُمك
                </label>
                <select
                  id="font-weight-select"
                  value={selectedBlock.style.fontWeight}
                  onChange={(e) =>
                    onUpdateBlock(
                      selectedBlock.id,
                      (b) => ({ ...b, style: { ...b.style, fontWeight: Number(e.target.value) } }),
                      true,
                    )
                  }
                  className="w-full min-w-0 h-9 rounded-lg border border-[#d1d5db] bg-white px-1.5 text-xs text-[#111827] focus:border-[#2563eb] focus:outline-none"
                >
                  {WEIGHT_OPTIONS.map((w) => (
                    <option key={w.value} value={w.value}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Alignment + Italic + Direction */}
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="flex items-center p-0.5 rounded-lg bg-[#f3f4f6] border border-[#e5e7eb] flex-1 min-w-0">
                {(['right', 'center', 'left'] as TextAlign[]).map((align) => {
                  const Icon = align === 'left' ? AlignLeft : align === 'center' ? AlignCenter : AlignRight;
                  const active = selectedBlock.style.align === align;
                  const alignLabel = align === 'right' ? 'يمين' : align === 'center' ? 'وسط' : 'يسار';
                  return (
                    <button
                      key={align}
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, style: { ...b.style, align } }),
                          true,
                        )
                      }
                      title={`محاذاة لـ${alignLabel}`}
                      className={`flex-1 min-w-0 h-7 rounded-md flex items-center justify-center transition-colors ${
                        active ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  );
                })}
              </div>

              <button
                onClick={() =>
                  onUpdateBlock(
                    selectedBlock.id,
                    (b) => ({ ...b, style: { ...b.style, italic: !b.style.italic } }),
                    true,
                  )
                }
                title="خط مائل"
                className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors shrink-0 ${
                  selectedBlock.style.italic
                    ? 'bg-[#eef2ff] border-[#2563eb] text-[#2563eb]'
                    : 'bg-white border-[#e5e7eb] text-[#6b7280] hover:text-[#111827]'
                }`}
              >
                <Italic className="w-3.5 h-3.5" />
              </button>

              <button
                onClick={() =>
                  onUpdateBlock(
                    selectedBlock.id,
                    (b) => {
                      const nextDir: TextDirection = b.style.direction === 'rtl' ? 'ltr' : 'rtl';
                      return {
                        ...b,
                        isCustomFit: true,
                        style: { ...b.style, direction: nextDir },
                      };
                    },
                    true,
                  )
                }
                title="تبديل اتجاه النص (يمين / يسار)"
                className="h-8 px-2.5 rounded-lg border border-[#e5e7eb] bg-white text-[11px] font-medium text-[#374151] hover:border-[#9ca3af] whitespace-nowrap shrink-0"
              >
                {selectedBlock.style.direction === 'rtl' ? 'عربي' : 'لاتيني'}
              </button>
            </div>

            {/* Ink Color + Eyedropper */}
            <div className="min-w-0">
              <label className="block text-[11px] text-[#6b7280] mb-1">لون الحبر</label>
              <div className="flex items-center gap-1.5 min-w-0">
                <input
                  type="color"
                  value={selectedBlock.style.color}
                  onChange={(e) =>
                    onUpdateBlock(
                      selectedBlock.id,
                      (b) => ({ ...b, style: { ...b.style, color: e.target.value } }),
                      false,
                    )
                  }
                  onBlur={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                  className="w-9 h-9 rounded-lg border border-[#d1d5db] p-0.5 bg-white cursor-pointer shrink-0"
                />
                <input
                  type="text"
                  dir="ltr"
                  size={7}
                  value={selectedBlock.style.color}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (/^#[0-9a-fA-F]{0,6}$/.test(v)) {
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, color: v } }),
                        false,
                      );
                    }
                  }}
                  className="flex-1 min-w-0 w-0 h-9 rounded-lg border border-[#d1d5db] bg-white px-2 text-xs font-mono-tabular text-center text-[#111827] focus:border-[#2563eb] focus:outline-none"
                />
                <button
                  onClick={onToggleEyedropper}
                  title="التقاط لون الحبر مباشرة من الصفحة"
                  className={`h-9 px-2.5 rounded-lg border flex items-center gap-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    eyedropperActive
                      ? 'bg-[#2563eb] border-[#2563eb] text-white'
                      : 'bg-white border-[#d1d5db] text-[#374151] hover:bg-[#f9fafb]'
                  }`}
                >
                  <Pipette className="w-3.5 h-3.5 shrink-0" />
                  التقاط
                </button>
              </div>
            </div>
          </div>

          {/* Explicit User-Controlled Cut Margin Outside Selected Box */}
          {selectedBlock.eraseBackground && (() => {
            const pad = selectedBlock.erasePad ?? { top: 0, right: 0, bottom: 0, left: 0 };
            const hasAnyPad = pad.top > 0 || pad.right > 0 || pad.bottom > 0 || pad.left > 0;
            const uniformVal =
              pad.top === pad.right && pad.right === pad.bottom && pad.bottom === pad.left
                ? pad.top
                : Math.max(pad.top, pad.right, pad.bottom, pad.left);

            const setSide = (side: 'top' | 'right' | 'bottom' | 'left', raw: number) => {
              const val = Math.max(0, Math.min(24, Number((Number.isFinite(raw) ? raw : 0).toFixed(1))));
              onUpdateBlock(
                selectedBlock.id,
                (b) => ({
                  ...b,
                  erasePad: {
                    ...(b.erasePad ?? { top: 0, right: 0, bottom: 0, left: 0 }),
                    [side]: val,
                  },
                }),
                true,
              );
            };

            const setAllSides = (raw: number, record = true) => {
              const val = Math.max(0, Math.min(24, Number((Number.isFinite(raw) ? raw : 0).toFixed(1))));
              onUpdateBlock(
                selectedBlock.id,
                (b) => ({
                  ...b,
                  erasePad: { top: val, right: val, bottom: val, left: val },
                }),
                record,
              );
            };

            return (
              <div
                className="border-t border-[#eceff3] pt-4 space-y-2.5"
                onMouseEnter={() => onCutMarginHoverChange?.(true)}
                onMouseLeave={() => onCutMarginHoverChange?.(false)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#111827]">
                    القص خارج الإطار
                  </span>
                  {hasAnyPad && (
                    <button
                      onClick={() => setAllSides(0, true)}
                      className="text-[11px] font-medium text-[#2563eb] hover:underline"
                    >
                      إعادة ضبط ٠
                    </button>
                  )}
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>جميع الجوانب</span>
                    <span className="font-mono-tabular">{uniformVal.toFixed(1)} pt</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={12}
                    step={0.5}
                    value={Math.min(12, uniformVal)}
                    onChange={(e) => setAllSides(Number(e.target.value), false)}
                    onPointerUp={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                    className="w-full accent-amber-500"
                  />
                </div>

                <div className="grid grid-cols-4 gap-1.5 min-w-0">
                  {(
                    [
                      { key: 'top', label: 'أعلى' },
                      { key: 'right', label: 'يمين' },
                      { key: 'bottom', label: 'أسفل' },
                      { key: 'left', label: 'يسار' },
                    ] as const
                  ).map(({ key: side, label }) => (
                    <div key={side} className="min-w-0">
                      <label
                        htmlFor={`cut-pad-${side}`}
                        className="block text-[10px] text-[#6b7280] mb-0.5 text-center truncate"
                      >
                        {label}
                      </label>
                      <input
                        id={`cut-pad-${side}`}
                        type="number"
                        dir="ltr"
                        min={0}
                        max={24}
                        step={0.5}
                        value={pad[side]}
                        onChange={(e) => setSide(side, Number(e.target.value))}
                        className="w-full min-w-0 h-7 rounded-md border border-[#d1d5db] bg-white px-0.5 text-[11px] text-center font-mono-tabular text-[#111827] focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                  ))}
                </div>

                <p className="text-[10px] text-[#6b7280] leading-snug">
                  القيمة 0 تعني القص داخل الإطار فقط. يمكنك سحب الإطار أو أطرافه أو المقبض العلوي مباشرة على الصفحة.
                </p>
              </div>
            );
          })()}

          {/* Freehand Background Color Brush ("Drawer") */}
          <div className="border-t border-[#eceff3] pt-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#111827] flex items-center gap-1.5">
                <Paintbrush className="w-3.5 h-3.5 text-[#2563eb]" />
                فرشاة الخلفية
              </span>
              <button
                type="button"
                onClick={onToggleBrush}
                className={`h-7 px-2.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
                  brushActive
                    ? 'bg-[#2563eb] text-white'
                    : 'bg-[#eef2ff] text-[#2563eb] hover:bg-[#e0e7ff]'
                }`}
              >
                {brushActive ? 'إيقاف الرسم' : 'ابدأ الرسم'}
              </button>
            </div>

            <div className="flex items-center gap-1.5 min-w-0">
              <input
                type="color"
                value={brushColor}
                onChange={(e) => onChangeBrushColor(e.target.value)}
                title="اختر لون الخلفية للرسم"
                className="w-8 h-8 rounded-lg border border-[#d1d5db] p-0.5 bg-white cursor-pointer shrink-0"
              />
              {selectedBlock.bgColorHint && (
                <button
                  type="button"
                  onClick={() => onChangeBrushColor(selectedBlock.bgColorHint)}
                  title={`استخدام لون الخلفية المكتشف (${selectedBlock.bgColorHint})`}
                  style={{ backgroundColor: selectedBlock.bgColorHint }}
                  className="w-7 h-7 rounded-md border border-[#d1d5db] shadow-inner shrink-0 hover:scale-105 transition-transform"
                />
              )}
              <span
                dir="ltr"
                className="flex-1 min-w-0 h-8 rounded-lg border border-[#e5e7eb] bg-[#f9fafb] px-1.5 text-[11px] font-mono-tabular text-[#374151] flex items-center justify-center truncate"
              >
                {brushColor.toLowerCase()}
              </span>
              <button
                type="button"
                onClick={onToggleBrushEyedropper}
                title="التقاط لون الخلفية من الصفحة"
                className={`h-8 px-2 rounded-lg border flex items-center gap-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  brushEyedropperActive
                    ? 'bg-[#2563eb] border-[#2563eb] text-white'
                    : 'bg-white border-[#d1d5db] text-[#374151] hover:bg-[#f9fafb]'
                }`}
              >
                <Pipette className="w-3.5 h-3.5 shrink-0" />
                التقاط
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between text-[11px] text-[#6b7280] mb-1">
                <span>سُمك الفرشاة</span>
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    style={{
                      width: brushThickness,
                      height: brushThickness,
                      backgroundColor: brushColor,
                    }}
                    className="inline-block rounded-full border border-[#9ca3af] shrink-0"
                  />
                  <span dir="ltr" className="font-mono-tabular">
                    {brushThickness}px
                  </span>
                </div>
              </div>
              <input
                type="range"
                min={2}
                max={20}
                step={1}
                value={brushThickness}
                onChange={(e) => onChangeBrushThickness(Number(e.target.value))}
                className="w-full accent-[#2563eb]"
              />
            </div>

            <div className="flex items-center gap-1.5 min-w-0">
              <div className="flex items-center p-0.5 rounded-lg bg-[#f3f4f6] border border-[#e5e7eb] flex-1 min-w-0">
                <button
                  type="button"
                  onClick={() => onChangeBrushLayer('below')}
                  className={`flex-1 min-w-0 py-1 px-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                    brushLayer === 'below'
                      ? 'bg-white text-[#111827] shadow-sm'
                      : 'text-[#6b7280]'
                  }`}
                >
                  خلف النص
                </button>
                <button
                  type="button"
                  onClick={() => onChangeBrushLayer('above')}
                  className={`flex-1 min-w-0 py-1 px-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                    brushLayer === 'above'
                      ? 'bg-white text-[#111827] shadow-sm'
                      : 'text-[#6b7280]'
                  }`}
                >
                  فوق النص
                </button>
              </div>
              {brushStrokeCount > 0 && (
                <>
                  <button
                    type="button"
                    onClick={onUndoBrushStroke}
                    title="تراجع عن آخر ضربة فرشاة"
                    className="w-8 h-8 rounded-lg border border-[#e5e7eb] text-[#374151] hover:bg-[#f3f4f6] flex items-center justify-center shrink-0"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={onClearBrushStrokes}
                    title="مسح كل ضربات الفرشاة في هذه الصفحة"
                    className="w-8 h-8 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 flex items-center justify-center shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Fine Optical & Position Matching */}
          <div className="border-t border-[#eceff3] pt-3">
            <button
              onClick={() => setShowFineMatch((s) => !s)}
              className="w-full flex items-center justify-between py-1 text-xs font-semibold text-[#374151] hover:text-[#111827]"
            >
              <span>الضبط البصري والموضع</span>
              {showFineMatch ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {showFineMatch && (
              <div className="mt-3 space-y-3.5">
                {/* Fit mode */}
                <div className="flex items-center p-0.5 rounded-lg bg-[#f3f4f6] border border-[#e5e7eb]">
                  <button
                    onClick={() =>
                      onUpdateBlock(selectedBlock.id, (b) => ({ ...b, fitMode: 'auto' }), true)
                    }
                    className={`flex-1 py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      selectedBlock.fitMode === 'auto'
                        ? 'bg-white text-[#111827] shadow-sm'
                        : 'text-[#6b7280]'
                    }`}
                  >
                    ملاءمة الإطار
                  </button>
                  <button
                    onClick={() =>
                      onUpdateBlock(selectedBlock.id, (b) => ({ ...b, fitMode: 'keep-size' }), true)
                    }
                    className={`flex-1 py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                      selectedBlock.fitMode === 'keep-size'
                        ? 'bg-white text-[#111827] shadow-sm'
                        : 'text-[#6b7280]'
                    }`}
                  >
                    حفظ الحجم الأصلي
                  </button>
                </div>

                {/* Letter Spacing */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>تباعد الأحرف</span>
                    <span dir="ltr" className="font-mono-tabular">{selectedBlock.style.letterSpacingPt.toFixed(2)}pt</span>
                  </div>
                  <input
                    type="range"
                    min={-2.5}
                    max={4}
                    step={0.1}
                    value={selectedBlock.style.letterSpacingPt}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, letterSpacingPt: Number(e.target.value) } }),
                        false,
                      )
                    }
                    onPointerUp={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Softness Blur */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>نعومة المسح</span>
                    <span dir="ltr" className="font-mono-tabular">{selectedBlock.style.blurPx.toFixed(2)}px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.4}
                    step={0.05}
                    value={selectedBlock.style.blurPx}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, blurPx: Number(e.target.value) } }),
                        false,
                      )
                    }
                    onPointerUp={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Paper Grain Blend */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>ملمس الورق</span>
                    <span className="font-mono-tabular">{Math.round(selectedBlock.style.grainStrength * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={selectedBlock.style.grainStrength}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, grainStrength: Number(e.target.value) } }),
                        false,
                      )
                    }
                    onPointerUp={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Rotation Angle */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>زاوية الميل</span>
                    <span dir="ltr" className="font-mono-tabular">{selectedBlock.style.rotationDeg.toFixed(1)}°</span>
                  </div>
                  <input
                    type="range"
                    min={-45}
                    max={45}
                    step={0.2}
                    value={selectedBlock.style.rotationDeg}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({
                          ...b,
                          userRotated: true,
                          style: { ...b.style, rotationDeg: Number(e.target.value) },
                        }),
                        false,
                      )
                    }
                    onPointerUp={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Opacity */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1">
                    <span>كثافة الحبر</span>
                    <span className="font-mono-tabular">{Math.round(selectedBlock.style.opacity * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.35}
                    max={1}
                    step={0.02}
                    value={selectedBlock.style.opacity}
                    onChange={(e) =>
                      onUpdateBlock(
                        selectedBlock.id,
                        (b) => ({ ...b, style: { ...b.style, opacity: Number(e.target.value) } }),
                        false,
                      )
                    }
                    onPointerUp={() => onUpdateBlock(selectedBlock.id, (b) => b, true)}
                    className="w-full accent-[#2563eb]"
                  />
                </div>

                {/* Micro position nudge */}
                <div>
                  <div className="flex justify-between text-[11px] text-[#6b7280] mb-1.5">
                    <span>تحريك النص</span>
                    <span dir="ltr" className="font-mono-tabular">
                      {selectedBlock.offsetXPt.toFixed(1)}, {selectedBlock.offsetYPt.toFixed(1)} pt
                    </span>
                  </div>
                  <div dir="ltr" className="grid grid-cols-4 gap-1.5">
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetXPt: Number((b.offsetXPt - 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="تحريك لليسار 0.5 نقطة"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetYPt: Number((b.offsetYPt - 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="تحريك للأعلى 0.5 نقطة"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetYPt: Number((b.offsetYPt + 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="تحريك للأسفل 0.5 نقطة"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() =>
                        onUpdateBlock(
                          selectedBlock.id,
                          (b) => ({ ...b, offsetXPt: Number((b.offsetXPt + 0.5).toFixed(1)) }),
                          true,
                        )
                      }
                      className="h-8 rounded-md border border-[#e5e7eb] hover:bg-[#f3f4f6] flex items-center justify-center"
                      title="تحريك لليمين 0.5 نقطة"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>
    );
  }

  return (
    <aside
      dir="rtl"
      className="w-[min(340px,92vw)] lg:w-[300px] shrink-0 border-l border-[#e2e5ea] bg-white flex flex-col h-full overflow-hidden shadow-2xl lg:shadow-none"
    >
      <div className="h-11 px-4 border-b border-[#e2e5ea] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-semibold text-[#111827] whitespace-nowrap">المحرر اليدوي</span>
          <span className="text-[11px] font-mono-tabular text-[#9ca3af]">
            {blocks.length}
          </span>
        </div>
        {onCollapse && (
          <button
            onClick={onCollapse}
            title="إخفاء المحرر اليدوي"
            className="p-1.5 rounded-md text-[#6b7280] hover:text-[#111827] hover:bg-[#f3f4f6] transition-colors"
          >
            <PanelRightClose className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="p-3 border-b border-[#eceff3] space-y-2.5 shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[#9ca3af] absolute right-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            dir="auto"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ابحث عن نص أو رقم…"
            className="w-full h-9 sm:h-8 pr-8 pl-3 rounded-lg border border-[#e5e7eb] bg-[#f9fafb] text-base sm:text-xs text-[#111827] placeholder:text-[#9ca3af] focus:bg-white focus:border-[#2563eb] focus:outline-none"
          />
        </div>

        <div className="flex items-center p-0.5 rounded-lg bg-[#f3f4f6]">
          <button
            onClick={() => setListFilter('all')}
            className={`flex-1 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              listFilter === 'all' ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'
            }`}
          >
            الكل ({blocks.length})
          </button>
          <button
            onClick={() => setListFilter('edited')}
            className={`flex-1 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              listFilter === 'edited' ? 'bg-white text-[#111827] shadow-sm' : 'text-[#6b7280] hover:text-[#111827]'
            }`}
          >
            المعدّل ({editedCount})
          </button>
        </div>
      </div>

      <div
        className="flex-1 overflow-y-auto divide-y divide-[#f1f3f6]"
        onMouseLeave={() => onHoverBlock?.(null)}
      >
        {isAnalyzing && blocks.length === 0 ? (
          <div className="p-6 text-center space-y-2.5">
            <div className="w-5 h-5 border-2 border-[#2563eb] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs font-medium text-[#374151]">جارٍ قراءة التخطيط والخطوط…</p>
            <p className="text-[11px] text-[#6b7280]">استخراج العربية والإنجليزية والأرقام</p>
            {onCancelScan && (
              <button
                type="button"
                onClick={onCancelScan}
                className="mt-1 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-red-700 text-[11px] font-medium hover:bg-red-100 transition-colors"
              >
                إلغاء المسح
              </button>
            )}
          </div>
        ) : filteredBlocks.length === 0 ? (
          <div className="p-6 text-center">
            <p className="text-xs text-[#6b7280] mb-3.5 leading-relaxed">
              {listFilter === 'edited'
                ? 'لا توجد تعديلات في هذه الصفحة بعد. انقر على أي نص في المستند لتعديله.'
                : blocks.length === 0
                  ? 'جاهز للتعديل. اضغط على مسح الصفحة لاكتشاف كل النصوص، أو استخدم تحديد منطقة لاختيار حقل واحد.'
                  : 'لم يتم العثور على نص مطابق.'}
            </p>
            {blocks.length === 0 && (
              <button
                onClick={onRunDeepDetect}
                disabled={isAnalyzing}
                className="px-4 py-2 rounded-lg bg-[#111827] text-white text-xs font-semibold hover:bg-[#1f2937] disabled:opacity-50"
              >
                {isAnalyzing ? 'جارٍ المسح…' : 'مسح الصفحة'}
              </button>
            )}
          </div>
        ) : (
          filteredBlocks.map((block) => {
            const modified = isBlockModified(block);
            const isHovered = hoveredBlockId === block.id;
            return (
              <button
                key={block.id}
                onMouseEnter={() => onHoverBlock?.(block.id)}
                onMouseLeave={() => onHoverBlock?.(null)}
                onFocus={() => onHoverBlock?.(block.id)}
                onBlur={() => onHoverBlock?.(null)}
                onClick={() => {
                  onHoverBlock?.(null);
                  onSelectBlock(block.id);
                }}
                className={`w-full text-right px-4 py-2.5 transition-colors block border-r-2 ${
                  isHovered
                    ? 'bg-[#eef2ff] border-r-[#2563eb]'
                    : 'border-r-transparent hover:bg-[#f8faff]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span
                    dir="auto"
                    className={`text-xs leading-snug line-clamp-2 ${
                      modified ? 'font-semibold text-[#1d4ed8]' : 'text-[#111827]'
                    }`}
                  >
                    {block.text}
                  </span>
                  {modified && (
                    <span className="text-[10px] font-medium text-[#2563eb] shrink-0">
                      معدّل
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[#9ca3af] font-mono-tabular">
                  <span dir="ltr">{block.style.fontSizePt.toFixed(0)}pt</span>
                  <span aria-hidden="true">·</span>
                  <span>{block.style.direction === 'rtl' ? 'عربي' : 'لاتيني'}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
};
